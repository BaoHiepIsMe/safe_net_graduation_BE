import { Injectable, Logger, Optional } from '@nestjs/common';
import { ErrorCode } from '../../common/constants/error-codes';
import {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../common/errors/app.error';
import { isMinor } from '../../common/utils/age.util';
import { Prisma } from '../../generated/prisma/client';
import { NotificationsService } from '../notifications/notifications.service';
import type {
  KinLinkBody,
  KinLinkFromSpecBody,
  KinLinkPreviewNewBody,
  KinLinkSpec,
} from './dto/kin-link.dto';
import { suggestFromLabels } from './kinship/kin-link.suggestions';
import { FamilyAccessService } from './family-access.service';
import {
  KinLinkRow,
  KinLinksRepository,
  NewKinLink,
} from './kin-links.repository';
import { checkLinkSet, normalizeDirection } from './kinship/kin-link.rules';
import { Gender, KinshipResult } from './kinship/kinship.codes';
import {
  computeKinship,
  KinLinkInput,
  KinMember,
} from './kinship/kinship.engine';

interface Actor {
  userId: string;
  memberId: string;
  isAdmin: boolean;
  /** May propose links about themselves: an adult who is not hired. */
  canPropose: boolean;
  ownerUserId: string;
}

/** Stands for the person being invited before they have a membership. */
const NEW_MEMBER = '__new_member__';

const pairOf = (link: { fromMemberId: string; toMemberId: string }) =>
  [link.fromMemberId, link.toMemberId].sort().join('|');

type KinNews = 'proposed' | 'added' | 'confirmed' | 'rejected';

const KIN_NEWS: Record<
  KinNews,
  { title: string; message: string; en: { title: string; message: string } }
> = {
  proposed: {
    title: 'Quan hệ gia đình cần xác nhận',
    message:
      '{name} đề xuất một quan hệ gia đình. Mở Quan hệ gia đình để xác nhận.',
    en: {
      title: 'Family relationship to confirm',
      message:
        '{name} proposed a family relationship. Open Family relationships to confirm it.',
    },
  },
  added: {
    title: 'Quan hệ gia đình đã cập nhật',
    message: '{name} đã cập nhật quan hệ gia đình của bạn.',
    en: {
      title: 'Family relationship updated',
      message: '{name} updated your family relationships.',
    },
  },
  confirmed: {
    title: 'Quan hệ đã được xác nhận',
    message: '{name} đã đồng ý quan hệ bạn đề xuất.',
    en: {
      title: 'Relationship confirmed',
      message: '{name} agreed to the relationship you proposed.',
    },
  },
  rejected: {
    title: 'Quan hệ bị từ chối',
    message: '{name} đã từ chối quan hệ bạn đề xuất.',
    en: {
      title: 'Relationship declined',
      message: '{name} declined the relationship you proposed.',
    },
  },
};

const asGender = (value: string | null | undefined): Gender =>
  value === 'male' || value === 'female' ? value : null;

/**
 * Kinship links of a family (docs/family_kinship_plan.md, sections 3 and 6).
 *
 * A family admin's link is in force at once. A member may propose a link
 * about themselves; it waits for the other person or an admin. Children and
 * hired caregivers do not create or approve links. Pending links are seen
 * only by the proposer, the other person and admins, and never feed the
 * kinship words.
 */
@Injectable()
export class KinLinksService {
  private readonly logger = new Logger(KinLinksService.name);

  constructor(
    private readonly repository: KinLinksRepository,
    private readonly familyAccess: FamilyAccessService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  async list(userId: string, familyId: string) {
    const actor = await this.actor(userId, familyId);
    const links = await this.repository.listLinks(familyId);
    return links
      .filter((link) => this.canSee(actor, link))
      .map((link) => this.map(link));
  }

  async create(userId: string, familyId: string, body: KinLinkBody) {
    const actor = await this.actor(userId, familyId);
    const link = this.toNewLink(body);
    this.requireCanTouch(actor, link);
    const { links } = await this.loadPair(familyId, link);
    const taken = links.find(
      (l) => pairOf(l) === pairOf(link) && l.status !== 'replaced',
    );
    if (taken) {
      throw new ConflictError(
        taken.status === 'confirmed'
          ? 'Hai người này đã có quan hệ; hãy sửa quan hệ đó'
          : 'Hai người này đang có một đề xuất chờ xác nhận',
        ErrorCode.KIN_LINK_PAIR_TAKEN,
      );
    }
    this.requireValidSet(links, { ...link, status: 'confirmed' });
    const saved = await this.save(() =>
      this.repository.createLink(familyId, userId, link, {
        confirmed: actor.isAdmin,
      }),
    );
    await this.tell(
      actor,
      familyId,
      saved,
      actor.isAdmin ? 'added' : 'proposed',
    );
    return this.map(saved);
  }

  /**
   * Creates (or with [body.replacesLinkId] replaces) a link told as "member
   * is X of Y", the way the relationship forms ask it.
   */
  async createFromSpec(
    userId: string,
    familyId: string,
    body: KinLinkFromSpecBody,
  ) {
    const actor = await this.actor(userId, familyId);
    const members = await this.repository.listKinMembers(familyId);
    const anchorId =
      body.kinLink.memberId ??
      members.find((m) => m.userId === actor.ownerUserId)?.id;
    const onTree = (id: string | undefined) =>
      members.some((m) => m.id === id && !m.isHired);
    if (
      !onTree(body.memberId) ||
      !onTree(anchorId) ||
      anchorId === body.memberId
    ) {
      throw new BusinessRuleError(
        ErrorCode.KIN_LINK_INVALID,
        'Hai người phải là thành viên khác nhau trong gia đình',
      );
    }
    const link = this.specToLink(body.kinLink, body.memberId, anchorId!);
    const linkBody: KinLinkBody = {
      fromMemberId: link.fromMemberId,
      toMemberId: link.toMemberId,
      kind: link.kind as KinLinkBody['kind'],
      note: body.kinLink.note,
      ...(link.variant
        ? { variant: link.variant as KinLinkBody['variant'] }
        : {}),
      ...(link.kind === 'sibling' ? { olderMemberId: link.olderMemberId } : {}),
      ...(link.declaredCode
        ? { declaredCode: link.declaredCode as KinLinkBody['declaredCode'] }
        : {}),
    };
    return body.replacesLinkId
      ? this.replace(userId, familyId, body.replacesLinkId, linkBody)
      : this.create(userId, familyId, linkBody);
  }

  /**
   * "Cần xác nhận" for the caller: pending links waiting for their decision,
   * members whose word for them is in conflict, and, for admins, what the
   * old relationship labels suggest (docs/family_kinship_plan.md, section 9).
   */
  async attention(userId: string, familyId: string) {
    const actor = await this.actor(userId, familyId);
    const [members, links] = await Promise.all([
      this.repository.listKinMembers(familyId),
      this.repository.listLinks(familyId),
    ]);
    const toDecide = links.filter(
      (link) =>
        link.status === 'pending' &&
        link.createdBy !== actor.userId &&
        members.some((m) => m.id === link.fromMemberId) &&
        members.some((m) => m.id === link.toMemberId) &&
        (actor.isAdmin ||
          (actor.canPropose &&
            (link.fromMemberId === actor.memberId ||
              link.toMemberId === actor.memberId))),
    );
    const words = await this.kinshipFor(familyId, actor.memberId);
    const conflicts = [...words.entries()]
      .filter(([, word]) => word === 'conflict')
      .map(([memberId]) => memberId);
    const owner = members.find((m) => m.userId === actor.ownerUserId);
    const suggestions =
      actor.isAdmin && owner
        ? suggestFromLabels(
            owner.id,
            members.map((m) => ({
              id: m.id,
              familyLabel: m.familyLabel,
              isHired: m.isHired,
            })),
            links,
          )
        : [];
    return {
      toDecide: toDecide.map((link) => this.map(link)),
      conflicts,
      suggestions,
      count: toDecide.length + conflicts.length + suggestions.length,
    };
  }

  /** Proposes (or, for an admin, applies) a new version of a link. */
  async replace(
    userId: string,
    familyId: string,
    linkId: string,
    body: KinLinkBody,
  ) {
    const actor = await this.actor(userId, familyId);
    const old = await this.requireLink(familyId, linkId);
    const link = this.toNewLink(body);
    if (old.status !== 'confirmed' || pairOf(old) !== pairOf(link)) {
      throw new ConflictError(
        'Chỉ sửa được quan hệ đang có hiệu lực của cùng hai người',
        ErrorCode.KIN_LINK_INVALID_STATE,
      );
    }
    this.requireCanTouch(actor, link);
    const { links } = await this.loadPair(familyId, link);
    this.requireValidSet(
      links.filter((l) => l.id !== old.id),
      { ...link, status: 'confirmed' },
    );
    if (actor.isAdmin) {
      const replaced = await this.save(() =>
        this.repository.replaceNow(familyId, old.id, userId, link),
      );
      await this.tell(actor, familyId, replaced, 'added');
      return this.map(replaced);
    }
    const proposed = await this.save(() =>
      this.repository.createLink(familyId, userId, link, {
        confirmed: false,
        replacesLinkId: old.id,
      }),
    );
    await this.tell(actor, familyId, proposed, 'proposed');
    return this.map(proposed);
  }

  /**
   * An admin deletes at once. A person in the pair withdraws or refuses a
   * pending link, and proposes the removal of a confirmed one.
   */
  async remove(userId: string, familyId: string, linkId: string) {
    const actor = await this.actor(userId, familyId);
    const link = await this.requireLink(familyId, linkId);
    if (actor.isAdmin || link.status === 'pending') {
      this.requireCanDecide(actor, link, { allowCreator: true });
      await this.repository.deleteLink(link.id);
      return null;
    }
    this.requireCanTouch(actor, link);
    if (link.status !== 'confirmed') {
      throw new ConflictError(
        'Quan hệ này không còn hiệu lực',
        ErrorCode.KIN_LINK_INVALID_STATE,
      );
    }
    const removal = await this.save(() =>
      this.repository.createLink(
        familyId,
        userId,
        {
          fromMemberId: link.fromMemberId,
          toMemberId: link.toMemberId,
          kind: 'removal',
          variant: null,
          spouseStatus: null,
          olderMemberId: null,
          halfSibling: false,
          declaredCode: null,
        },
        { confirmed: false, replacesLinkId: link.id },
      ),
    );
    await this.tell(actor, familyId, removal, 'proposed');
    return this.map(removal);
  }

  async confirm(userId: string, familyId: string, linkId: string) {
    const actor = await this.actor(userId, familyId);
    const link = await this.requirePending(familyId, linkId);
    this.requireCanDecide(actor, link, { allowCreator: false });
    if (link.kind !== 'removal') {
      const links = await this.repository.listLinks(familyId);
      this.requireValidSet(
        links.filter((l) => l.id !== link.id && l.id !== link.replacesLinkId),
        { ...link, status: 'confirmed' },
      );
    }
    const confirmed = await this.save(() =>
      this.repository.confirmLink(link, userId),
    );
    await this.tell(actor, familyId, link, 'confirmed');
    return confirmed ? this.map(confirmed) : null;
  }

  async reject(userId: string, familyId: string, linkId: string) {
    const actor = await this.actor(userId, familyId);
    const link = await this.requirePending(familyId, linkId);
    this.requireCanDecide(actor, link, { allowCreator: true });
    await this.repository.deleteLink(link.id);
    // A proposer withdrawing their own link tells nobody.
    if (link.createdBy !== userId) {
      await this.tell(actor, familyId, link, 'rejected');
    }
    return null;
  }

  /**
   * The words the caller would see if [body] were in force, without saving:
   * for every member, and between the two people of the link.
   */
  async preview(userId: string, familyId: string, body: KinLinkBody) {
    const actor = await this.actor(userId, familyId);
    const link = this.toNewLink(body);
    const { links, members } = await this.loadPair(familyId, link);
    const hypothetical = [
      ...links.filter(
        (l) => l.status === 'confirmed' && pairOf(l) !== pairOf(link),
      ),
      { ...link, status: 'confirmed' },
    ];
    const violation = checkLinkSet(hypothetical);
    const kinMembers = members
      .filter((m) => !m.isHired)
      .map((m) => this.kinMember(m));
    const viewerWords = computeKinship(
      actor.memberId,
      kinMembers,
      hypothetical,
    );
    return {
      valid: violation === null,
      violation,
      fromIsToTo:
        computeKinship(link.toMemberId, kinMembers, hypothetical).get(
          link.fromMemberId,
        ) ?? 'unknown',
      toIsToFrom:
        computeKinship(link.fromMemberId, kinMembers, hypothetical).get(
          link.toMemberId,
        ) ?? 'unknown',
      kinship: Object.fromEntries(viewerWords),
    };
  }

  /** The link a spec describes, with [newMemberId] as the new person. */
  specToLink(
    spec: KinLinkSpec,
    newMemberId: string,
    anchorMemberId: string,
  ): NewKinLink {
    const base = {
      variant: null,
      spouseStatus: null,
      olderMemberId: null,
      halfSibling: false,
      declaredCode: null,
    };
    switch (spec.relation) {
      case 'parent':
        return {
          ...base,
          fromMemberId: newMemberId,
          toMemberId: anchorMemberId,
          kind: 'parent',
          variant: spec.variant ?? 'birth',
        };
      case 'child':
        return {
          ...base,
          fromMemberId: anchorMemberId,
          toMemberId: newMemberId,
          kind: 'parent',
          variant: spec.variant ?? 'birth',
        };
      case 'spouse':
        return normalizeDirection({
          ...base,
          fromMemberId: newMemberId,
          toMemberId: anchorMemberId,
          kind: 'spouse',
          spouseStatus: 'current',
        });
      case 'sibling':
        return normalizeDirection({
          ...base,
          fromMemberId: newMemberId,
          toMemberId: anchorMemberId,
          kind: 'sibling',
          olderMemberId:
            spec.older === 'new'
              ? newMemberId
              : spec.older === 'member'
                ? anchorMemberId
                : null,
        });
      case 'declared':
        return {
          ...base,
          fromMemberId: newMemberId,
          toMemberId: anchorMemberId,
          kind: 'declared',
          declaredCode: spec.declaredCode ?? null,
        };
      case 'grandchild':
        // No code says "grandchild" from below: the member is declared the
        // grandparent instead, which reads back as cháu nội / cháu ngoại.
        return {
          ...base,
          fromMemberId: anchorMemberId,
          toMemberId: newMemberId,
          kind: 'declared',
          declaredCode:
            spec.side === 'maternal'
              ? 'maternal_grandparent'
              : 'paternal_grandparent',
        };
    }
  }

  /**
   * Checks a spec before the invitation or request is saved: the anchor is
   * an accepted member on the tree (the owner for a join by code) and the
   * link breaks no rule. Returns the anchor member id.
   */
  async validateSpec(
    familyId: string,
    spec: KinLinkSpec,
    options: { ownerUserId: string; ownerOnly: boolean },
  ): Promise<string> {
    const members = await this.repository.listKinMembers(familyId);
    const owner = members.find((m) => m.userId === options.ownerUserId);
    const anchorId = spec.memberId ?? owner?.id;
    const anchor = members.find((m) => m.id === anchorId);
    if (!anchor || anchor.isHired || (options.ownerOnly && anchor !== owner)) {
      throw new BusinessRuleError(
        ErrorCode.KIN_LINK_INVALID,
        options.ownerOnly
          ? 'Khi xin vào bằng mã, chỉ chọn quan hệ với chủ nhóm'
          : 'Người thân được chọn không có trong nhóm',
      );
    }
    const links = await this.repository.listLinks(familyId);
    this.requireValidSet(links, {
      ...this.specToLink(spec, NEW_MEMBER, anchor.id),
      status: 'confirmed',
    });
    return anchor.id;
  }

  /**
   * Saves the proposed link of an invitation or a join request. It replaces
   * any earlier proposal for that membership and waits for the acceptance or
   * the approval.
   */
  async proposeForNewMember(
    familyId: string,
    actorUserId: string,
    newMemberId: string,
    spec: KinLinkSpec,
    anchorMemberId: string,
  ) {
    await this.repository.deletePendingFor(newMemberId);
    return this.save(() =>
      this.repository.createLink(
        familyId,
        actorUserId,
        this.specToLink(spec, newMemberId, anchorMemberId),
        { confirmed: false },
      ),
    );
  }

  /**
   * The membership was accepted or approved: its proposed links come into
   * force. A link that no longer fits the family (someone else was linked
   * meanwhile) is dropped rather than blocking the membership.
   */
  async confirmForNewMember(
    familyId: string,
    memberId: string,
    confirmerUserId: string,
  ): Promise<number> {
    const pending = await this.repository.listPendingFor(memberId);
    let confirmed = 0;
    for (const link of pending) {
      const links = await this.repository.listLinks(familyId);
      const violation = checkLinkSet([
        ...links.filter((l) => l.id !== link.id),
        { ...link, status: 'confirmed' },
      ]);
      const pairTaken = links.some(
        (l) => l.status === 'confirmed' && pairOf(l) === pairOf(link),
      );
      if (violation || pairTaken) {
        await this.repository.deleteLink(link.id);
        continue;
      }
      await this.repository.confirmLink(link, confirmerUserId);
      confirmed++;
    }
    return confirmed;
  }

  /**
   * The proposed link of each pending membership, told from the new
   * person's side, as the join request form sent it.
   */
  async specsForNewMembers(memberIds: string[]) {
    const specs = new Map<string, KinLinkSpec>();
    for (const memberId of memberIds) {
      const [link] = await this.repository.listPendingFor(memberId);
      if (!link) continue;
      const spec = this.linkToSpec(link, memberId);
      if (spec) specs.set(memberId, spec);
    }
    return specs;
  }

  private linkToSpec(
    link: KinLinkRow,
    newMemberId: string,
  ): KinLinkSpec | null {
    const newIsFrom = link.fromMemberId === newMemberId;
    const memberId = newIsFrom ? link.toMemberId : link.fromMemberId;
    switch (link.kind) {
      case 'parent':
        return {
          memberId,
          relation: newIsFrom ? 'parent' : 'child',
          variant: (link.variant ?? 'birth') as KinLinkSpec['variant'],
        };
      case 'spouse':
        return { memberId, relation: 'spouse' };
      case 'sibling':
        return {
          memberId,
          relation: 'sibling',
          older:
            link.olderMemberId === newMemberId
              ? 'new'
              : link.olderMemberId === memberId
                ? 'member'
                : null,
        };
      case 'declared':
        if (
          !newIsFrom &&
          (link.declaredCode === 'paternal_grandparent' ||
            link.declaredCode === 'maternal_grandparent')
        ) {
          return {
            memberId,
            relation: 'grandchild',
            side:
              link.declaredCode === 'maternal_grandparent'
                ? 'maternal'
                : 'paternal',
          };
        }
        return newIsFrom && link.declaredCode
          ? {
              memberId,
              relation: 'declared',
              declaredCode: link.declaredCode as KinLinkSpec['declaredCode'],
            }
          : null;
      default:
        return null;
    }
  }

  /** The membership will not happen: drop what was proposed for it. */
  dropForNewMember(memberId: string) {
    return this.repository.deletePendingFor(memberId);
  }

  /**
   * "Quan hệ dự kiến" while inviting or approving: what the new person would
   * be to each member, worked out without saving. Admins only.
   */
  async previewNew(
    userId: string,
    familyId: string,
    body: KinLinkPreviewNewBody,
  ) {
    const actor = await this.actor(userId, familyId);
    if (!actor.isAdmin) {
      throw new ForbiddenError(
        'Chỉ quản lý nhóm được xem quan hệ dự kiến',
        ErrorCode.KIN_LINK_ACCESS_DENIED,
      );
    }
    const members = await this.repository.listKinMembers(familyId);
    const anchorId =
      body.kinLink.memberId ??
      members.find((m) => m.userId === actor.ownerUserId)?.id;
    const anchor = members.find((m) => m.id === anchorId && !m.isHired);
    if (!anchor) {
      throw new BusinessRuleError(
        ErrorCode.KIN_LINK_INVALID,
        'Người thân được chọn không có trong nhóm',
      );
    }
    const candidate = body.candidateMemberId
      ? await this.repository.findMember(familyId, body.candidateMemberId)
      : null;
    const newMember: KinMember = {
      id: NEW_MEMBER,
      gender: asGender(candidate?.profile?.gender),
      dateOfBirth: candidate?.profile?.dateOfBirth ?? null,
    };
    const links = (await this.repository.listLinks(familyId)).filter(
      (l) =>
        !candidate ||
        (l.fromMemberId !== candidate.id && l.toMemberId !== candidate.id),
    );
    const hypothetical: KinLinkInput[] = [
      ...links,
      {
        ...this.specToLink(body.kinLink, NEW_MEMBER, anchor.id),
        status: 'confirmed',
      },
    ];
    const violation = checkLinkSet(hypothetical);
    const onTree = [
      ...members.filter((m) => !m.isHired).map((m) => this.kinMember(m)),
      newMember,
    ];
    const newIsTo: Record<string, KinshipResult> = {};
    for (const member of onTree) {
      if (member.id === NEW_MEMBER) continue;
      newIsTo[member.id] =
        computeKinship(member.id, onTree, hypothetical).get(NEW_MEMBER) ??
        'unknown';
    }
    return { valid: violation === null, violation, newIsTo };
  }

  /**
   * What every member is to [viewerMemberId], from the confirmed links. Hired
   * caregivers are not on the tree: they get null.
   */
  async kinshipFor(
    familyId: string,
    viewerMemberId: string,
  ): Promise<Map<string, KinshipResult | null>> {
    const [members, links] = await Promise.all([
      this.repository.listKinMembers(familyId),
      this.repository.listLinks(familyId),
    ]);
    const viewer = members.find((m) => m.id === viewerMemberId);
    const result = new Map<string, KinshipResult | null>();
    const onTree = members.filter((m) => !m.isHired);
    const words =
      viewer && !viewer.isHired
        ? computeKinship(
            viewerMemberId,
            onTree.map((m) => this.kinMember(m)),
            links,
          )
        : new Map<string, KinshipResult>();
    for (const member of members) {
      if (member.id === viewerMemberId) continue;
      result.set(
        member.id,
        member.isHired || viewer?.isHired
          ? null
          : (words.get(member.id) ?? 'unknown'),
      );
    }
    return result;
  }

  private kinMember(m: {
    id: string;
    profile: { gender: string | null; dateOfBirth: Date | null } | null;
  }): KinMember {
    return {
      id: m.id,
      gender: asGender(m.profile?.gender),
      dateOfBirth: m.profile?.dateOfBirth ?? null,
    };
  }

  /**
   * Tells the people a saved link concerns, after it is committed. A
   * proposal goes to the other person and the admins (who can decide it);
   * an admin's change to the two people; a decision to the proposer. Only
   * news: a failure is logged and never undoes the link.
   */
  private async tell(
    actor: Actor,
    familyId: string,
    link: KinLinkRow,
    news: KinNews,
  ) {
    if (!this.notifications) return;
    try {
      const members = await this.repository.listKinMembers(familyId);
      const userOf = (id: string) => members.find((m) => m.id === id)?.userId;
      const pair = [userOf(link.fromMemberId), userOf(link.toMemberId)];
      const admins = members
        .filter(
          (m) =>
            m.userId === actor.ownerUserId || (m.canManageCare && !m.isHired),
        )
        .map((m) => m.userId);
      const recipients = (
        news === 'proposed'
          ? [...pair, ...admins]
          : news === 'added'
            ? pair
            : [link.createdBy]
      ).filter((id): id is string => Boolean(id) && id !== actor.userId);
      if (recipients.length === 0) return;
      const me = members.find((m) => m.userId === actor.userId);
      const name =
        me?.displayName?.trim() || me?.profile?.fullName?.trim() || null;
      const text = KIN_NEWS[news];
      const proposer = members.find((m) => m.userId === link.createdBy);
      const links = await this.repository.listLinks(familyId);
      const previous = link.replacesLinkId
        ? await this.repository.findLink(familyId, link.replacesLinkId)
        : null;
      const before = links.filter(
        (l) => l.id !== link.id && l.id !== previous?.id,
      );
      if (previous) before.push({ ...previous, status: 'confirmed' });
      const after = before.filter((l) => l.id !== previous?.id);
      if (link.kind !== 'removal') after.push({ ...link, status: 'confirmed' });
      const onTree = members
        .filter((m) => !m.isHired)
        .map((m) => this.kinMember(m));
      const metadataByRecipient: Record<string, Record<string, unknown>> = {};
      for (const recipientUserId of new Set(recipients)) {
        const viewer = members.find((m) => m.userId === recipientUserId);
        const anchor =
          viewer && pair.includes(recipientUserId)
            ? viewer.id
            : link.toMemberId;
        const other = members.find(
          (m) =>
            m.id ===
            (anchor === link.fromMemberId
              ? link.toMemberId
              : link.fromMemberId),
        );
        const relationBefore =
          computeKinship(anchor, onTree, before).get(other?.id ?? '') ??
          'unknown';
        const relationAfter =
          computeKinship(anchor, onTree, after).get(other?.id ?? '') ??
          'unknown';
        metadataByRecipient[recipientUserId] = {
          detail: {
            version: 1,
            familyName: me?.family?.familyName,
            actorUserId: actor.userId,
            actorName: name,
            actorRole:
              actor.userId === actor.ownerUserId
                ? 'owner'
                : actor.isAdmin
                  ? 'care'
                  : 'member',
            proposerName: proposer?.displayName ?? proposer?.profile?.fullName,
            proposerRole:
              proposer?.userId === actor.ownerUserId
                ? 'owner'
                : proposer?.canManageCare
                  ? 'care'
                  : 'member',
            memberId: other?.id,
            memberUserId: other?.userId,
            memberName: other?.displayName ?? other?.profile?.fullName,
            gender: other?.profile?.gender,
            relationBefore,
            relationAfter,
            note: link.note ?? null,
          },
        };
      }
      await this.notifications.notifyFamilyEvent({
        familyId,
        senderUserId: actor.userId,
        recipientUserIds: [...new Set(recipients)],
        type: 'family_kin_link',
        title: text.title,
        message: text.message.replace('{name}', name ?? 'Một thành viên'),
        english: {
          title: text.en.title,
          message: text.en.message.replace('{name}', name ?? 'A family member'),
        },
        metadata: { linkId: link.id, news },
        metadataByRecipient,
      });
    } catch {
      this.logger.warn('Kin link notification failed');
    }
  }

  private async actor(userId: string, familyId: string): Promise<Actor> {
    const membership = await this.familyAccess.requireAcceptedMember(
      userId,
      familyId,
    );
    const isOwner = membership.family?.ownerUserId === userId;
    const isAdmin =
      isOwner || (Boolean(membership.canManageCare) && !membership.isHired);
    const minor = isMinor(membership.profile?.dateOfBirth ?? null);
    return {
      userId,
      memberId: membership.id,
      isAdmin,
      canPropose: isAdmin || (!membership.isHired && !minor),
      ownerUserId: membership.family?.ownerUserId ?? '',
    };
  }

  private canSee(actor: Actor, link: KinLinkRow) {
    return (
      link.status === 'confirmed' ||
      actor.isAdmin ||
      link.createdBy === actor.userId ||
      link.fromMemberId === actor.memberId ||
      link.toMemberId === actor.memberId
    );
  }

  /** Admins may link anyone; others only themselves. */
  private requireCanTouch(
    actor: Actor,
    link: { fromMemberId: string; toMemberId: string },
  ) {
    const isParty =
      link.fromMemberId === actor.memberId ||
      link.toMemberId === actor.memberId;
    if (!actor.isAdmin && !(actor.canPropose && isParty)) {
      throw new ForbiddenError(
        'Bạn chỉ được đề xuất quan hệ giữa mình và người khác',
        ErrorCode.KIN_LINK_ACCESS_DENIED,
      );
    }
  }

  /**
   * Admins decide any pending link. The other person in the pair may agree
   * or refuse; the proposer may only withdraw ([allowCreator]).
   */
  private requireCanDecide(
    actor: Actor,
    link: KinLinkRow,
    { allowCreator }: { allowCreator: boolean },
  ) {
    if (actor.isAdmin) return;
    const isParty =
      link.fromMemberId === actor.memberId ||
      link.toMemberId === actor.memberId;
    const isCreator = link.createdBy === actor.userId;
    const allowed = actor.canPropose && (isCreator ? allowCreator : isParty);
    if (!allowed) {
      throw new ForbiddenError(
        'Bạn không thể xác nhận quan hệ này',
        ErrorCode.KIN_LINK_ACCESS_DENIED,
      );
    }
  }

  private toNewLink(body: KinLinkBody): NewKinLink {
    return normalizeDirection({
      fromMemberId: body.fromMemberId,
      toMemberId: body.toMemberId,
      kind: body.kind,
      variant: body.kind === 'parent' ? (body.variant ?? 'birth') : null,
      spouseStatus:
        body.kind === 'spouse' ? (body.spouseStatus ?? 'current') : null,
      olderMemberId:
        body.kind === 'sibling' ? (body.olderMemberId ?? null) : null,
      halfSibling: body.kind === 'sibling' ? Boolean(body.halfSibling) : false,
      note: body.note?.trim() || null,
      declaredCode:
        body.kind === 'declared' ? (body.declaredCode ?? null) : null,
    });
  }

  /** The family's links, after checking both people are on the tree. */
  private async loadPair(familyId: string, link: NewKinLink) {
    const [members, links] = await Promise.all([
      this.repository.listKinMembers(familyId),
      this.repository.listLinks(familyId),
    ]);
    for (const id of [link.fromMemberId, link.toMemberId]) {
      const member = members.find((m) => m.id === id);
      if (!member || member.isHired) {
        throw new BusinessRuleError(
          ErrorCode.KIN_LINK_INVALID,
          'Chỉ liên kết được thành viên trong nhóm, không gồm người chăm sóc thuê',
        );
      }
    }
    return { members, links };
  }

  private requireValidSet(existing: KinLinkInput[], next: KinLinkInput) {
    const violation = checkLinkSet([...existing, next]);
    if (violation === 'too_many_parents') {
      throw new BusinessRuleError(
        ErrorCode.KIN_LINK_TOO_MANY_PARENTS,
        'Một người chỉ có tối đa hai cha mẹ ruột',
      );
    }
    if (violation === 'ancestor_cycle') {
      throw new BusinessRuleError(
        ErrorCode.KIN_LINK_ANCESTOR_CYCLE,
        'Quan hệ này khiến một người là tổ tiên của chính mình',
      );
    }
    if (violation === 'sibling_order_cycle') {
      throw new BusinessRuleError(
        ErrorCode.KIN_LINK_SIBLING_ORDER_CYCLE,
        'Thứ tự anh chị em bị mâu thuẫn',
      );
    }
  }

  private async requireLink(familyId: string, linkId: string) {
    const link = await this.repository.findLink(familyId, linkId);
    if (!link || link.status === 'replaced') {
      throw new NotFoundError(
        'Không tìm thấy quan hệ',
        ErrorCode.KIN_LINK_NOT_FOUND,
      );
    }
    return link;
  }

  private async requirePending(familyId: string, linkId: string) {
    const link = await this.requireLink(familyId, linkId);
    if (link.status !== 'pending') {
      throw new ConflictError(
        'Quan hệ này không còn chờ xác nhận',
        ErrorCode.KIN_LINK_INVALID_STATE,
      );
    }
    return link;
  }

  /** A race on the per-pair unique indexes reads as "pair taken". */
  private async save<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictError(
          'Hai người này đang có một đề xuất chờ xác nhận',
          ErrorCode.KIN_LINK_PAIR_TAKEN,
        );
      }
      throw error;
    }
  }

  private map(link: KinLinkRow) {
    return {
      id: link.id,
      familyId: link.familyId,
      fromMemberId: link.fromMemberId,
      toMemberId: link.toMemberId,
      kind: link.kind,
      variant: link.variant,
      spouseStatus: link.spouseStatus,
      olderMemberId: link.olderMemberId,
      halfSibling: link.halfSibling,
      declaredCode: link.declaredCode,
      status: link.status,
      replacesLinkId: link.replacesLinkId,
      createdByUserId: link.createdBy,
      createdAt: link.createdAt,
      confirmedAt: link.confirmedAt,
      note: link.note,
    };
  }
}
