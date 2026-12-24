import {
  memberDisplaySnapshot,
  memberRoleSnapshot,
} from '../notifications/notification-detail';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ErrorCode } from '../../common/constants/error-codes';
import {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../common/errors/app.error';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import {
  ageGroupOf,
  isEffectiveCareRecipient,
  isMinor,
  isSenior,
  isUnder13,
} from '../../common/utils/age.util';
import { Prisma } from '../../generated/prisma/client';
import { NotificationsService } from '../notifications/notifications.service';
import {
  ApproveJoinRequestDto,
  CreateFamilyDto,
  CreateInvitationDto,
  FamilyPaginationDto,
  JoinFamilyDto,
  TransferOwnershipDto,
  UpdateFamilyDto,
  UpdateFamilyMemberDto,
} from './dto/family.dto';
import {
  FAMILY_LOW_BATTERY_PERCENT,
  holdsPermission,
  invitationCutoff,
  invitationExpiresAt,
  MANAGER_PERMISSIONS,
  ManagerPermission,
  resolveIsHired,
} from './families.constants';
import {
  FamiliesRepository,
  ResolvedInvitationData,
  ResolvedMemberUpdateData,
} from './families.repository';
import { FamilyAccessService } from './family-access.service';
import type { KinLinkSpec } from './dto/kin-link.dto';
import { KinLinksService } from './kin-links.service';
import type { KinshipResult } from './kinship/kinship.codes';

function invitationEmailHint(email?: string): string | null {
  if (!email) return null;
  const [local, domain] = email.split('@');
  const visible = local.slice(0, Math.min(2, local.length - 1));
  return `${visible}***@${domain}`;
}

@Injectable()
export class FamiliesService {
  private readonly logger = new Logger(FamiliesService.name);

  constructor(
    private readonly familiesRepository: FamiliesRepository,
    private readonly familyAccess: FamilyAccessService,
    @Optional() private readonly notificationsService?: NotificationsService,
    @Optional() private readonly realtime?: RealtimeGateway,
    @Optional() private readonly kinLinks?: KinLinksService,
  ) {}

  async createFamily(actorUserId: string, dto: CreateFamilyDto) {
    const result = await this.familiesRepository.createFamilyWithOwner(
      actorUserId,
      dto,
    );
    if (result.outcome === 'dob_required') {
      throw new BusinessRuleError(
        ErrorCode.PROFILE_DATE_OF_BIRTH_REQUIRED,
        'Vui lòng cập nhật ngày sinh trước khi tạo nhóm gia đình',
      );
    }
    if (result.outcome === 'minor_forbidden') {
      throw new ForbiddenError(
        'Tài khoản dưới 18 tuổi không thể tạo nhóm gia đình',
        ErrorCode.MINOR_CANNOT_CREATE_FAMILY,
      );
    }
    return {
      ...this.mapFamily(result.family),
      membership: this.mapMember(result.membership, result.family.ownerUserId),
    };
  }

  async listFamilies(userId: string, pagination: FamilyPaginationDto) {
    const { memberships, total } = await this.familiesRepository.listFamilies(
      userId,
      pagination,
    );
    return {
      data: memberships.map((membership) => ({
        ...this.mapFamily(membership.family),
        ...this.mapCallerMembershipSummary(membership),
      })),
      pagination: this.page(pagination, total),
    };
  }

  async getFamily(userId: string, familyId: string) {
    const membership = await this.familyAccess.requireAcceptedMember(
      userId,
      familyId,
    );
    return {
      ...this.mapFamily(membership.family),
      ...this.mapCallerMembershipSummary(membership),
    };
  }

  async updateFamily(userId: string, familyId: string, dto: UpdateFamilyDto) {
    await this.familyAccess.requireFamilyAdmin(userId, familyId);
    return this.mapFamily(
      await this.familiesRepository.updateFamily(familyId, dto),
    );
  }

  async archiveFamily(userId: string, familyId: string): Promise<void> {
    await this.familyAccess.requireOwner(userId, familyId);
    await this.familiesRepository.archiveFamily(familyId);
  }

  /** The caller's archived families, which only the owner can bring back. */
  async listArchivedFamilies(userId: string) {
    const families = await this.familiesRepository.listArchivedFamilies(userId);
    return families.map((family) => ({
      ...this.mapFamily(family),
      memberCount: family._count.members,
      archivedAt: family.updatedAt,
    }));
  }

  async unarchiveFamily(userId: string, familyId: string) {
    const family = await this.familiesRepository.unarchiveFamily(
      familyId,
      userId,
    );
    if (!family) {
      throw new NotFoundError(
        'Không tìm thấy nhóm đã lưu trữ của bạn',
        ErrorCode.FAMILY_NOT_FOUND,
      );
    }
    return this.mapFamily(family);
  }

  /** Makes this family the one the caller's apps open first. */
  async setPrimaryFamily(userId: string, familyId: string) {
    await this.familyAccess.requireAcceptedMember(userId, familyId);
    await this.familiesRepository.setPrimaryFamily(userId, familyId);
    return { familyId, isPrimary: true };
  }

  /** Alert and battery counts per family for the family switcher. */
  familySummaries(userId: string) {
    return this.familiesRepository.familySummaries(
      userId,
      FAMILY_LOW_BATTERY_PERCENT,
    );
  }

  /**
   * An admin who may decide join requests: the owner, or a full manager
   * whose "Duyệt thành viên" is not switched off.
   */
  private async requireApprover(userId: string, familyId: string) {
    const actor = await this.familyAccess.requireFamilyAdmin(userId, familyId);
    if (!holdsPermission(actor, 'canApproveMembers')) {
      throw new ForbiddenError(
        'Bạn không có quyền duyệt thành viên trong gia đình này',
        ErrorCode.FAMILY_ACCESS_DENIED,
      );
    }
    return actor;
  }

  async listMembers(
    userId: string,
    familyId: string,
    pagination: FamilyPaginationDto,
  ) {
    const actor = await this.familyAccess.requireAcceptedMember(
      userId,
      familyId,
    );
    const { members, total } = await this.familiesRepository.listMembers(
      familyId,
      pagination,
    );
    const kinship = await this.kinshipFor(familyId, actor.id);
    return {
      data: members.map((member) => ({
        ...this.mapMember(member, actor.family?.ownerUserId),
        kinship: this.kinshipOf(kinship, member.id, actor.id),
      })),
      pagination: this.page(pagination, total),
    };
  }

  async getFamilyPresence(userId: string, familyId: string) {
    await this.familyAccess.requireAcceptedMember(userId, familyId);
    const members = await this.familiesRepository.listPresenceMembers(familyId);
    return {
      data: members.map((m) => ({
        userId: m.userId,
        online: this.realtime?.isUserOnline(m.userId) ?? false,
        lastSeenAt: m.profile?.lastSeenAt?.toISOString() ?? null,
      })),
    };
  }

  async getMember(userId: string, familyId: string, memberId: string) {
    const actor = await this.familyAccess.requireAcceptedMember(
      userId,
      familyId,
    );
    const member = await this.familiesRepository.findMember(familyId, memberId);
    if (!member || member.status !== 'accepted') {
      throw new NotFoundError(
        'Không tìm thấy thành viên gia đình',
        ErrorCode.FAMILY_MEMBER_NOT_FOUND,
      );
    }
    const kinship = await this.kinshipFor(familyId, actor.id);
    return {
      ...this.mapMember(member, actor.family?.ownerUserId),
      kinship: this.kinshipOf(kinship, member.id, actor.id),
    };
  }

  /**
   * What every member is to the caller, worked out once per request. A
   * failure here never breaks the member list: the app falls back to labels.
   */
  private async kinshipFor(
    familyId: string,
    viewerMemberId: string,
  ): Promise<Map<string, KinshipResult | null> | null> {
    if (!this.kinLinks) return null;
    try {
      return await this.kinLinks.kinshipFor(familyId, viewerMemberId);
    } catch (error) {
      this.logger.warn(
        `Kinship lookup failed: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      return null;
    }
  }

  /** `null` for the caller themself, hired caregivers or when not worked out. */
  private kinshipOf(
    kinship: Map<string, KinshipResult | null> | null,
    memberId: string,
    viewerMemberId: string,
  ): KinshipResult | null {
    if (!kinship || memberId === viewerMemberId) return null;
    return kinship.get(memberId) ?? null;
  }

  async updateMember(
    actorUserId: string,
    familyId: string,
    memberId: string,
    dto: UpdateFamilyMemberDto,
  ) {
    // Any accepted member may edit their own name, sharing and resign as
    // manager; changes to other members are gated in resolveMemberUpdate.
    const actor = await this.familyAccess.requireAcceptedMember(
      actorUserId,
      familyId,
    );
    const target = await this.familiesRepository.findMember(familyId, memberId);
    if (!target || target.status !== 'accepted') {
      throw new NotFoundError(
        'Không tìm thấy thành viên gia đình',
        ErrorCode.FAMILY_MEMBER_NOT_FOUND,
      );
    }

    const ownerUserId = actor.family.ownerUserId;
    const resolved = this.resolveMemberUpdate(actor, target, ownerUserId, dto);
    const result =
      await this.familiesRepository.updateMemberWithManagerInvariant(
        familyId,
        memberId,
        resolved.data,
        {
          actorUserId,
          ownerUserId,
          actorManager: !!actor.canManageCare,
          actorHired: !!actor.isHired,
          targetUpdatedAt: target.updatedAt,
        },
      );
    if (result.outcome === 'last_manager') {
      throw new BusinessRuleError(
        ErrorCode.CANNOT_REMOVE_LAST_MANAGER,
        'Gia đình phải có ít nhất một quản lý',
      );
    }
    if (result.outcome === 'invalid_care_scope') {
      throw new BusinessRuleError(
        ErrorCode.CARE_SCOPE_INVALID,
        'Phạm vi chăm sóc phải gồm các thành viên đang được chăm sóc trong gia đình',
      );
    }
    if (result.outcome !== 'updated') {
      throw new NotFoundError(
        'Không tìm thấy thành viên gia đình',
        ErrorCode.FAMILY_MEMBER_NOT_FOUND,
      );
    }

    if (resolved.permissionsChanged) {
      await this.notifyAllFamilyMembers(familyId, actorUserId, {
        type: 'family_role_changed',
        title: 'Thay đổi quyền trong gia đình',
        english: {
          title: 'Family permissions changed',
          message: 'Family permissions or care assignments have been updated.',
        },
        message:
          'Quyền hoặc phạm vi chăm sóc trong gia đình vừa được cập nhật.',
        metadata: {
          memberId: result.member.id,
          action: 'member_permissions_updated',
          detail: {
            ...memberDisplaySnapshot(result.member),
            actorUserId,
            actorName: actor.displayName ?? actor.profile?.fullName,
            actorRole: memberRoleSnapshot(actor, ownerUserId).role,
            roleBefore: memberRoleSnapshot(
              result.previous ?? target,
              ownerUserId,
            ).role,
            permissionsBefore: memberRoleSnapshot(
              result.previous ?? target,
              ownerUserId,
            ).permissions,
            roleAfter: memberRoleSnapshot(result.member, ownerUserId).role,
            permissionsAfter: memberRoleSnapshot(result.member, ownerUserId)
              .permissions,
          },
        },
      });
    }

    return this.mapMember(result.member, ownerUserId);
  }

  async removeMember(
    actorUserId: string,
    familyId: string,
    memberId: string,
  ): Promise<void> {
    const actor = await this.familyAccess.requireFamilyAdmin(
      actorUserId,
      familyId,
    );
    const target = await this.familiesRepository.findMember(familyId, memberId);
    if (!target || target.status !== 'accepted') {
      throw new NotFoundError(
        'Không tìm thấy thành viên gia đình',
        ErrorCode.FAMILY_MEMBER_NOT_FOUND,
      );
    }

    const ownerUserId = actor.family?.ownerUserId ?? target.family?.ownerUserId;
    this.assertMemberRemovalAllowed(actor, target, ownerUserId);
    const result =
      await this.familiesRepository.removeMemberWithManagerInvariant(
        familyId,
        memberId,
      );
    if (result.outcome === 'last_manager') {
      throw new BusinessRuleError(
        ErrorCode.CANNOT_REMOVE_LAST_MANAGER,
        'Gia đình phải có ít nhất một quản lý',
      );
    }
    if (result.outcome !== 'removed') {
      throw new NotFoundError(
        'Không tìm thấy thành viên gia đình',
        ErrorCode.FAMILY_MEMBER_NOT_FOUND,
      );
    }
    await this.revokeRealtimeAccess(target.userId, familyId);
  }

  /** Committed removal: realtime cleanup must never fail the request. */
  private async revokeRealtimeAccess(
    userId: string,
    familyId: string,
  ): Promise<void> {
    try {
      await this.realtime?.revokeFamilyRooms(userId, familyId);
    } catch {
      this.logger.warn('Realtime room revocation failed');
    }
  }

  async createInvitation(
    actorUserId: string,
    familyId: string,
    dto: CreateInvitationDto,
  ) {
    const actor = await this.familyAccess.requireFamilyAdmin(
      actorUserId,
      familyId,
    );
    const target =
      await this.familiesRepository.findProfileByInvitationTarget(dto);
    if (!target || target.accountStatus !== 'active') {
      throw new NotFoundError(
        'Không thể gửi lời mời tới người dùng này',
        ErrorCode.FAMILY_INVITATION_NOT_FOUND,
      );
    }
    if (target.id === actorUserId) {
      throw new BusinessRuleError(
        ErrorCode.CANNOT_INVITE_SELF,
        'Không thể tự mời chính mình',
      );
    }

    const existing = await this.familiesRepository.findMembershipForUser(
      familyId,
      target.id,
    );
    if (existing?.status === 'accepted') {
      throw new ConflictError(
        'Người dùng đã là thành viên gia đình',
        ErrorCode.FAMILY_MEMBER_ALREADY_EXISTS,
      );
    }
    if (
      (existing?.status === 'pending' || existing?.status === 'requested') &&
      !this.isExpired(existing.invitedAt)
    ) {
      throw new ConflictError(
        'Lời mời hoặc yêu cầu đang chờ xử lý đã tồn tại',
        ErrorCode.FAMILY_INVITATION_ALREADY_EXISTS,
      );
    }

    const targetIsMinor = isMinor(target.dateOfBirth);
    const wantsHired = resolveIsHired(dto.familyLabel, dto.isHired);
    if (wantsHired) {
      if (targetIsMinor) {
        throw new BusinessRuleError(
          ErrorCode.MEMBER_ROLE_CHANGE_DENIED,
          'Người dưới 18 tuổi không thể làm người chăm sóc thuê',
        );
      }
      const careScopeIds = dto.careScopeMemberIds ?? [];
      if (
        careScopeIds.length === 0 ||
        !(await this.familiesRepository.validateCareScopeMembers(
          familyId,
          careScopeIds,
          existing?.id,
        ))
      ) {
        throw new BusinessRuleError(
          ErrorCode.CARE_SCOPE_INVALID,
          'Phạm vi chăm sóc phải gồm các thành viên đang được chăm sóc trong gia đình',
        );
      }
    }

    const isHired = !targetIsMinor && wantsHired;
    const canManageCare = targetIsMinor
      ? false
      : isHired
        ? true
        : Boolean(dto.canManageCare);
    const isCareRecipient = targetIsMinor
      ? false
      : Boolean(dto.isCareRecipient);
    const careRecipientSetBy = targetIsMinor
      ? null
      : dto.isCareRecipient !== undefined
        ? actorUserId
        : null;

    // "Là gì của ai": checked before anything is saved. A hired caregiver is
    // not on the family tree, so their invitation carries no link.
    const kinAnchorId =
      dto.kinLink && !isHired && this.kinLinks
        ? await this.kinLinks.validateSpec(familyId, dto.kinLink, {
            ownerUserId: actor.family?.ownerUserId ?? '',
            ownerOnly: false,
          })
        : null;

    const data: ResolvedInvitationData = {
      // Never derive these hints from the target's private profile.
      invitationPhoneHint: dto.phoneNumber
        ? `***${dto.phoneNumber.slice(-4)}`
        : null,
      invitationEmailHint: invitationEmailHint(dto.email),
      familyLabel: dto.familyLabel,
      displayName: dto.displayName,
      canManageCare,
      careGrantedBy: canManageCare ? actorUserId : null,
      isCareRecipient,
      careRecipientSetBy,
      isHired,
      careScopeMemberIds: isHired ? (dto.careScopeMemberIds ?? []) : [],
    };

    try {
      const invitation = existing
        ? await this.familiesRepository.renewInvitation(
            existing.id,
            actorUserId,
            data,
          )
        : await this.familiesRepository.createInvitation(
            familyId,
            target.id,
            actorUserId,
            data,
          );
      if (dto.kinLink && kinAnchorId) {
        await this.safeKin('propose invitation link', () =>
          this.kinLinks!.proposeForNewMember(
            familyId,
            actorUserId,
            invitation.id,
            dto.kinLink!,
            kinAnchorId,
          ),
        );
      }
      // Committed first: a failed notice must not undo the invitation.
      await this.notifyInvitation(target.id, actorUserId, invitation);
      return this.mapInvitation(invitation, actor.family?.ownerUserId);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictError(
          'Thành viên hoặc lời mời đã tồn tại',
          ErrorCode.FAMILY_INVITATION_ALREADY_EXISTS,
        );
      }
      throw error;
    }
  }

  async listPendingInvitations(
    userId: string,
    pagination: FamilyPaginationDto,
  ) {
    const { invitations, total } =
      await this.familiesRepository.listPendingInvitations(userId, pagination);
    return {
      data: invitations.map((invitation) => {
        const dob = invitation.profile?.dateOfBirth;
        const minor = isMinor(dob);
        const senior = isSenior(dob);
        const isHired = !minor && Boolean(invitation.isHired);
        const canManageCare = minor
          ? false
          : isHired
            ? true
            : Boolean(invitation.canManageCare);
        const effectiveCareRecipient =
          minor ||
          (invitation.careRecipientSetBy === null
            ? senior
            : Boolean(invitation.isCareRecipient));
        const careManagers = invitation.family.members.map((manager) => ({
          id: manager.id,
          userId: manager.userId,
          familyLabel: manager.familyLabel,
          displayName: manager.displayName,
          isHired: Boolean(manager.isHired),
          fullName: manager.profile?.fullName ?? null,
          avatarUrl: manager.profile?.avatarUrl ?? null,
        }));
        return {
          id: invitation.id,
          familyLabel: invitation.familyLabel,
          displayName: invitation.displayName,
          canManageCare,
          isCareRecipient: effectiveCareRecipient,
          isMinor: minor,
          isHired,
          careScopeMemberIds: isHired
            ? (invitation.careScopes ?? []).map(
                (scope: { targetMemberId: string }) => scope.targetMemberId,
              )
            : [],
          careManagers,
          invitedAt: invitation.invitedAt,
          expiresAt: this.expiresAt(invitation.invitedAt),
          family: {
            ...this.mapFamily(invitation.family),
            memberCount: invitation.family._count.members,
          },
          invitedBy: invitation.inviter,
        };
      }),
      pagination: this.page(pagination, total),
    };
  }

  acceptInvitation(userId: string, invitationId: string) {
    return this.processInvitation(userId, invitationId, 'accepted');
  }

  rejectInvitation(userId: string, invitationId: string) {
    return this.processInvitation(userId, invitationId, 'rejected');
  }

  private async processInvitation(
    userId: string,
    invitationId: string,
    status: 'accepted' | 'rejected',
  ) {
    const result = await this.familiesRepository.transitionInvitation(
      invitationId,
      userId,
      status,
    );
    if (result.outcome === 'not_found') {
      throw new NotFoundError(
        'Không tìm thấy lời mời',
        ErrorCode.FAMILY_INVITATION_NOT_FOUND,
      );
    }
    if (result.outcome === 'forbidden') {
      throw new ForbiddenError(
        'Bạn không có quyền xử lý lời mời này',
        ErrorCode.FAMILY_INVITATION_ACCESS_DENIED,
      );
    }
    if (result.outcome === 'invalid_state') {
      throw new BusinessRuleError(
        ErrorCode.FAMILY_INVITATION_INVALID_STATE,
        'Lời mời không còn ở trạng thái chờ xử lý',
      );
    }
    if (result.outcome === 'expired') {
      throw new BusinessRuleError(
        ErrorCode.FAMILY_INVITATION_EXPIRED,
        'Lời mời đã hết hạn',
      );
    }
    if (result.outcome === 'dob_required') {
      throw new BusinessRuleError(
        ErrorCode.PROFILE_DATE_OF_BIRTH_REQUIRED,
        'Vui lòng cập nhật ngày sinh trước khi nhận lời mời',
      );
    }
    if (result.outcome === 'reused') return this.mapMember(result.membership);
    const { id: memberId, familyId } = result.membership;
    await this.safeKin('settle invitation link', () =>
      status === 'accepted' && !result.membership.isHired
        ? this.kinLinks!.confirmForNewMember(familyId, memberId, userId)
        : this.kinLinks!.dropForNewMember(memberId),
    );
    return this.mapMember(result.membership);
  }

  async listSentInvitations(
    userId: string,
    familyId: string,
    pagination: FamilyPaginationDto,
  ) {
    const actor = await this.familyAccess.requireFamilyAdmin(userId, familyId);
    const { invitations, total } =
      await this.familiesRepository.listSentInvitations(familyId, pagination);
    return {
      data: invitations.map((invitation) => ({
        ...this.mapInvitation(invitation, actor.family?.ownerUserId),
        invitedBy: invitation.inviter,
      })),
      pagination: this.page(pagination, total),
    };
  }

  async cancelInvitation(
    userId: string,
    familyId: string,
    invitationId: string,
  ): Promise<void> {
    await this.familyAccess.requireFamilyAdmin(userId, familyId);
    const result = await this.familiesRepository.cancelInvitation(
      familyId,
      invitationId,
    );
    if (result.outcome === 'cancelled') {
      await this.safeKin('drop invitation link', () =>
        this.kinLinks!.dropForNewMember(invitationId),
      );
      return;
    }
    this.throwInvitationOutcome(result.outcome);
  }

  async resendInvitation(
    userId: string,
    familyId: string,
    invitationId: string,
  ) {
    const actor = await this.familyAccess.requireFamilyAdmin(userId, familyId);
    const result = await this.familiesRepository.resendInvitation(
      familyId,
      invitationId,
      userId,
    );
    if (result.outcome === 'resent') {
      if (result.notify)
        await this.notifyInvitation(
          result.member.userId,
          userId,
          result.member,
        );
      return this.mapInvitation(result.member, actor.family?.ownerUserId);
    }
    return this.throwInvitationOutcome(result.outcome);
  }

  async getInviteCode(userId: string, familyId: string) {
    await this.familyAccess.requireFamilyAdmin(userId, familyId);
    return this.familiesRepository.getOrCreateInviteCode(familyId);
  }

  async regenerateInviteCode(userId: string, familyId: string) {
    await this.familyAccess.requireFamilyAdmin(userId, familyId);
    return this.familiesRepository.regenerateInviteCode(familyId);
  }

  async getJoinPreview(rawCode: string) {
    const code = rawCode.trim().toUpperCase();
    const preview = await this.familiesRepository.findJoinPreviewByCode(code);
    if (!preview) {
      throw new NotFoundError(
        'Mã mời không hợp lệ hoặc đã hết hạn',
        ErrorCode.FAMILY_INVITE_CODE_INVALID,
      );
    }
    return preview;
  }

  async joinByCode(userId: string, dto: JoinFamilyDto) {
    const code = dto.code.trim().toUpperCase();
    let result;
    try {
      result = await this.familiesRepository.joinByInviteCode(
        userId,
        code,
        dto,
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictError(
          'Người dùng đã là thành viên gia đình',
          ErrorCode.FAMILY_MEMBER_ALREADY_EXISTS,
        );
      }
      throw error;
    }
    if (result.outcome === 'dob_required') {
      throw new BusinessRuleError(
        ErrorCode.PROFILE_DATE_OF_BIRTH_REQUIRED,
        'Vui lòng cập nhật ngày sinh trước khi xin vào nhóm',
      );
    }
    if (result.outcome === 'invalid_code') {
      throw new NotFoundError(
        'Mã mời không hợp lệ hoặc đã hết hạn',
        ErrorCode.FAMILY_INVITE_CODE_INVALID,
      );
    }
    if (result.outcome === 'already_member') {
      throw new ConflictError(
        'Bạn đã là thành viên của gia đình này',
        ErrorCode.FAMILY_MEMBER_ALREADY_EXISTS,
      );
    }

    // The requester may only say how they relate to the owner; an invalid
    // choice is left for the admin to make when approving.
    if (dto.kinLink && result.outcome === 'requested') {
      const spec = dto.kinLink;
      await this.safeKin('propose join request link', async () => {
        const anchorId = await this.kinLinks!.validateSpec(
          result.family.id,
          spec,
          { ownerUserId: result.family.ownerUserId, ownerOnly: true },
        );
        await this.kinLinks!.proposeForNewMember(
          result.family.id,
          userId,
          result.membership.id,
          spec,
          anchorId,
        );
      });
    }

    // A family that does not ask for approval takes the person in at once,
    // the same way an owner's approval would. If that fails the request
    // simply waits for an admin.
    if (
      result.outcome === 'requested' &&
      result.family.requireApproval === false
    ) {
      try {
        const member = await this.approveJoinRequest(
          result.family.ownerUserId,
          result.family.id,
          result.membership.id,
          {},
        );
        return {
          ...this.mapFamily(result.family),
          membership: member,
          requestedAt: result.membership.invitedAt,
          expiresAt: null,
          autoApproved: true,
        };
      } catch (error) {
        this.logger.warn(
          `Join without approval fell back to a request: ${error instanceof Error ? error.message : 'unknown'}`,
        );
      }
    }

    if (
      result.outcome === 'requested' &&
      Array.isArray(result.adminUserIds) &&
      result.adminUserIds.length > 0
    ) {
      const requesterName =
        result.membership.displayName ??
        result.membership.profile?.fullName ??
        'Một người dùng';
      await this.safeNotifyFamilyEvent({
        familyId: result.family.id,
        senderUserId: userId,
        recipientUserIds: result.adminUserIds,
        type: 'family_join_request',
        title: 'Yêu cầu tham gia gia đình',
        english: {
          title: 'Family join request',
          message: `${result.membership.displayName ?? result.membership.profile?.fullName ?? 'Someone'} requested to join ${result.family.familyName}.`,
        },
        message: `${requesterName} đã gửi yêu cầu tham gia ${result.family.familyName}.`,
        metadata: {
          memberId: result.membership.id,
        },
      });
    }

    return {
      ...this.mapFamily(result.family),
      membership: this.mapMember(result.membership, result.family.ownerUserId),
      requestedAt: result.membership.invitedAt,
      expiresAt: this.expiresAt(result.membership.invitedAt),
      autoApproved: false,
    };
  }

  async listJoinRequests(
    userId: string,
    familyId: string,
    pagination: FamilyPaginationDto,
  ) {
    await this.requireApprover(userId, familyId);
    const { requests, total } = await this.familiesRepository.listJoinRequests(
      familyId,
      pagination,
    );
    let proposed = new Map<string, KinLinkSpec>();
    await this.safeKin('read join request links', async () => {
      proposed = await this.kinLinks!.specsForNewMembers(
        requests.map((row) => row.id),
      );
    });
    return {
      data: requests.map((row) => ({
        id: row.id,
        familyId: row.familyId,
        userId: row.userId,
        familyLabel: row.familyLabel,
        /** What the requester said they are to the owner, if anything. */
        kinLink: proposed.get(row.id) ?? null,
        displayName: row.displayName,
        status: row.status,
        isMinor: isMinor(row.profile?.dateOfBirth),
        isSenior: isSenior(row.profile?.dateOfBirth),
        /** The requester's note, and whether they typed or scanned the code. */
        message: row.joinMessage ?? null,
        source: row.joinSource ?? null,
        requestedAt: row.invitedAt,
        expiresAt: this.expiresAt(row.invitedAt),
        profile: {
          id: row.profile.id,
          fullName: row.profile.fullName,
          avatarUrl: row.profile.avatarUrl,
          gender: row.profile.gender ?? null,
        },
      })),
      pagination: this.page(pagination, total),
    };
  }

  async listOwnJoinRequests(userId: string, pagination: FamilyPaginationDto) {
    const { requests, total } =
      await this.familiesRepository.listOwnJoinRequests(userId, pagination);
    return {
      data: requests.map((row) => ({
        id: row.id,
        familyId: row.familyId,
        userId: row.userId,
        familyLabel: row.familyLabel,
        displayName: row.displayName,
        status: row.status,
        requestedAt: row.invitedAt,
        expiresAt: this.expiresAt(row.invitedAt),
        family: {
          ...this.mapFamily(row.family),
          owner: row.family.owner
            ? {
                userId: row.family.owner.id,
                fullName: row.family.owner.fullName,
                avatarUrl: row.family.owner.avatarUrl,
              }
            : null,
        },
      })),
      pagination: this.page(pagination, total),
    };
  }

  async approveJoinRequest(
    actorUserId: string,
    familyId: string,
    memberId: string,
    dto: ApproveJoinRequestDto,
  ) {
    const actor = await this.requireApprover(actorUserId, familyId);
    // An admin's choice of "là gì của ai" replaces the requester's; it is
    // checked before the approval so a bad link never half-applies.
    const kinAnchorId =
      dto.kinLink && this.kinLinks
        ? await this.kinLinks.validateSpec(familyId, dto.kinLink, {
            ownerUserId: actor.family?.ownerUserId ?? '',
            ownerOnly: false,
          })
        : null;
    const result = await this.familiesRepository.approveJoinRequest(
      familyId,
      memberId,
      actorUserId,
      dto,
    );
    if (result.outcome === 'not_found') {
      throw new NotFoundError(
        'Không tìm thấy yêu cầu tham gia',
        ErrorCode.FAMILY_JOIN_REQUEST_NOT_FOUND,
      );
    }
    if (result.outcome === 'invalid_state') {
      throw new BusinessRuleError(
        ErrorCode.FAMILY_JOIN_REQUEST_INVALID_STATE,
        'Yêu cầu tham gia không còn ở trạng thái chờ duyệt',
      );
    }
    if (result.outcome === 'expired') {
      throw new BusinessRuleError(
        ErrorCode.FAMILY_JOIN_REQUEST_EXPIRED,
        'Yêu cầu tham gia đã hết hạn',
      );
    }
    if (result.outcome === 'dob_required') {
      throw new BusinessRuleError(
        ErrorCode.PROFILE_DATE_OF_BIRTH_REQUIRED,
        'Người xin vào chưa cập nhật ngày sinh',
      );
    }
    if (result.outcome === 'minor_cannot_be_caregiver') {
      throw new BusinessRuleError(
        ErrorCode.MEMBER_ROLE_CHANGE_DENIED,
        'Người dưới 18 tuổi không thể làm người chăm sóc thuê',
      );
    }
    if (result.outcome === 'invalid_care_scope') {
      throw new BusinessRuleError(
        ErrorCode.CARE_SCOPE_INVALID,
        'Phạm vi chăm sóc phải gồm các thành viên đang được chăm sóc trong gia đình',
      );
    }

    await this.safeKin('settle join request link', async () => {
      if (result.member.isHired) {
        await this.kinLinks!.dropForNewMember(memberId);
        return;
      }
      if (dto.kinLink && kinAnchorId) {
        await this.kinLinks!.proposeForNewMember(
          familyId,
          actorUserId,
          memberId,
          dto.kinLink,
          kinAnchorId,
        );
      }
      await this.kinLinks!.confirmForNewMember(familyId, memberId, actorUserId);
    });

    await this.safeNotifyFamilyEvent({
      familyId,
      senderUserId: actorUserId,
      recipientUserIds: [result.member.userId],
      type: 'family_join_request_processed',
      title: 'Yêu cầu tham gia đã được duyệt',
      english: {
        title: 'Join request approved',
        message: `You have been accepted into ${actor.family?.familyName ?? 'the family'}.`,
      },
      message: `Bạn đã được chấp nhận vào ${actor.family?.familyName ?? 'nhóm gia đình'}.`,
      metadata: {
        memberId: result.member.id,
        decision: 'approved',
        detail: {
          version: 1,
          memberCount: result.memberCount,
          familyName: result.member.family.familyName,
          memberId: result.member.id,
          memberUserId: result.member.userId,
          memberName:
            result.member.displayName ?? result.member.profile?.fullName,
          familyLabel: result.member.familyLabel,
          actorUserId,
          actorName: actor.displayName ?? actor.profile?.fullName,
          roleAfter: result.member.canManageCare ? 'care' : 'member',
          note: null,
        },
      },
    });

    return this.mapMember(result.member, actor.family?.ownerUserId);
  }

  async rejectJoinRequest(
    actorUserId: string,
    familyId: string,
    memberId: string,
    reason?: string,
  ) {
    const actor = await this.requireApprover(actorUserId, familyId);
    const result = await this.familiesRepository.rejectJoinRequest(
      familyId,
      memberId,
      reason,
    );
    if (result.outcome === 'rejected') {
      await this.safeKin('drop join request link', () =>
        this.kinLinks!.dropForNewMember(memberId),
      );
    }
    if (result.outcome === 'not_found') {
      throw new NotFoundError(
        'Không tìm thấy yêu cầu tham gia',
        ErrorCode.FAMILY_JOIN_REQUEST_NOT_FOUND,
      );
    }
    if (result.outcome === 'invalid_state') {
      throw new BusinessRuleError(
        ErrorCode.FAMILY_JOIN_REQUEST_INVALID_STATE,
        'Yêu cầu tham gia không còn ở trạng thái chờ duyệt',
      );
    }

    await this.safeNotifyFamilyEvent({
      familyId,
      senderUserId: actorUserId,
      recipientUserIds: [result.member.userId],
      type: 'family_join_request_processed',
      title: 'Yêu cầu tham gia bị từ chối',
      english: {
        title: 'Join request declined',
        message: `Your request to join ${actor.family?.familyName ?? 'the family'} was declined.`,
      },
      message: `Yêu cầu tham gia ${actor.family?.familyName ?? 'nhóm gia đình'} đã bị từ chối.`,
      metadata: {
        memberId: result.member.id,
        decision: 'rejected',
        detail: {
          version: 1,
          inviteCode: result.member.joinInviteCode ?? null,
          familyName: result.member.family.familyName,
          memberId: result.member.id,
          memberUserId: result.member.userId,
          memberName:
            result.member.displayName ?? result.member.profile?.fullName,
          familyLabel: result.member.familyLabel,
          actorUserId,
          actorName: actor.displayName ?? actor.profile?.fullName,
          roleAfter: result.member.canManageCare ? 'care' : 'member',
          note: result.member.joinRejectionReason ?? reason ?? null,
        },
      },
    });

    return this.mapMember(result.member, actor.family?.ownerUserId);
  }

  async cancelJoinRequest(userId: string, memberId: string): Promise<void> {
    const result = await this.familiesRepository.cancelJoinRequest(
      memberId,
      userId,
    );
    if (result.outcome === 'not_found') {
      throw new NotFoundError(
        'Không tìm thấy yêu cầu tham gia',
        ErrorCode.FAMILY_JOIN_REQUEST_NOT_FOUND,
      );
    }
    if (result.outcome === 'forbidden') {
      throw new ForbiddenError(
        'Bạn không có quyền hủy yêu cầu tham gia này',
        ErrorCode.FAMILY_JOIN_REQUEST_ACCESS_DENIED,
      );
    }
    if (result.outcome === 'invalid_state') {
      throw new BusinessRuleError(
        ErrorCode.FAMILY_JOIN_REQUEST_INVALID_STATE,
        'Yêu cầu tham gia không còn ở trạng thái chờ duyệt',
      );
    }
    await this.safeKin('drop join request link', () =>
      this.kinLinks!.dropForNewMember(memberId),
    );
  }

  /**
   * Kinship bookkeeping after a membership change. The membership is already
   * committed; a failure here is logged, never undoes it.
   */
  private async safeKin(what: string, work: () => Promise<unknown>) {
    if (!this.kinLinks) return;
    try {
      await work();
    } catch (error) {
      this.logger.warn(
        `Kinship ${what} failed: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }

  async leaveFamily(userId: string, familyId: string): Promise<void> {
    const membership = await this.familyAccess.requireAcceptedMember(
      userId,
      familyId,
    );
    if (membership.family.ownerUserId === userId) {
      throw new ForbiddenError(
        'Chủ sở hữu cần chuyển quyền hoặc xóa gia đình trước khi rời',
        ErrorCode.FAMILY_OWNER_CANNOT_LEAVE,
      );
    }
    if (isMinor(membership.profile?.dateOfBirth)) {
      throw new ForbiddenError(
        'Trẻ em không thể tự rời gia đình',
        ErrorCode.CHILD_CANNOT_LEAVE_FAMILY,
      );
    }

    // Resolved before removal: afterwards the member no longer counts.
    const wasCareRecipient = isEffectiveCareRecipient(membership);
    const managersToNotify = wasCareRecipient
      ? await this.familyAccess.listManagersFor(membership.id)
      : [];

    const result =
      await this.familiesRepository.removeMemberWithManagerInvariant(
        familyId,
        membership.id,
      );
    if (result.outcome === 'last_manager') {
      throw new BusinessRuleError(
        ErrorCode.CANNOT_REMOVE_LAST_MANAGER,
        'Gia đình phải có ít nhất một quản lý',
      );
    }
    if (result.outcome !== 'removed') {
      throw new NotFoundError(
        'Không tìm thấy thành viên gia đình',
        ErrorCode.FAMILY_MEMBER_NOT_FOUND,
      );
    }
    await this.revokeRealtimeAccess(userId, familyId);

    if (managersToNotify.length > 0) {
      const displayName =
        membership.displayName ??
        membership.profile?.fullName ??
        'Một thành viên được chăm sóc';
      const recipientIds = managersToNotify
        .map((m) => m.userId)
        .filter((id) => id !== userId);
      await this.safeNotifyFamilyEvent({
        familyId,
        senderUserId: userId,
        recipientUserIds: recipientIds,
        type: 'care_recipient_left',
        title: 'Người được chăm sóc đã rời nhóm',
        english: {
          title: 'A care recipient left the family',
          message: `${membership.displayName ?? membership.profile?.fullName ?? 'A care recipient'} left ${membership.family.familyName}.`,
        },
        message: `${displayName} đã rời khỏi ${membership.family.familyName}.`,
        metadata: {
          memberId: membership.id,
          priority: 'normal',
          occurredAt: result.occurredAt?.toISOString(),
          detail: {
            ...memberDisplaySnapshot(result.member ?? membership),
            remainingMembers: result.remainingMembers,
          },
        },
      });
    }
  }

  async transferOwnership(
    userId: string,
    familyId: string,
    dto: TransferOwnershipDto,
  ) {
    const actor = await this.familyAccess.requireOwner(userId, familyId);
    const result = await this.familiesRepository.transferOwnership(
      familyId,
      userId,
      dto.memberId,
    );
    if (result.outcome === 'not_owner') {
      throw new ForbiddenError(
        'Chỉ chủ sở hữu được chuyển quyền',
        ErrorCode.FAMILY_ACCESS_DENIED,
      );
    }
    if (result.outcome === 'invalid_target') {
      throw new BusinessRuleError(
        ErrorCode.OWNERSHIP_TRANSFER_TARGET_INVALID,
        'Chỉ chuyển quyền cho người lớn đã là thành viên trong nhóm',
      );
    }

    await this.notifyAllFamilyMembers(familyId, userId, {
      type: 'family_role_changed',
      title: 'Chuyển chủ nhóm gia đình',
      english: {
        title: 'Family ownership transferred',
        message: 'Your family now has a new owner.',
      },
      message: 'Chủ nhóm gia đình vừa được chuyển giao.',
      metadata: {
        memberId: dto.memberId,
        action: 'ownership_transferred',
        ...(result.member
          ? {
              detail: {
                ...memberDisplaySnapshot(result.member),
                actorUserId: userId,
                actorName: actor.displayName ?? actor.profile?.fullName,
                actorRole: 'owner',
                roleBefore: memberRoleSnapshot(result.previous, userId).role,
                permissionsBefore: memberRoleSnapshot(result.previous, userId)
                  .permissions,
                roleAfter: 'owner',
                permissionsAfter: memberRoleSnapshot(
                  result.member,
                  result.member.userId,
                ).permissions,
              },
            }
          : {}),
      },
    });

    return this.mapFamily(result.family);
  }

  private resolveMemberUpdate(
    actor: {
      id: string;
      userId: string;
      canManageCare?: boolean;
      isHired?: boolean;
      family?: { ownerUserId: string };
    },
    target: {
      id: string;
      userId: string;
      familyLabel: string;
      displayName: string | null;
      canManageCare?: boolean;
      careGrantedBy?: string | null;
      isCareRecipient?: boolean;
      careRecipientSetBy?: string | null;
      isHired?: boolean;
      careScopes?: Array<{ targetMemberId: string }>;
      profile?: { dateOfBirth?: Date | null };
    },
    ownerUserId: string | undefined,
    dto: UpdateFamilyMemberDto,
  ): { data: ResolvedMemberUpdateData; permissionsChanged: boolean } {
    const actorIsOwner = ownerUserId === actor.userId;
    const actorIsAdmin =
      actorIsOwner || (Boolean(actor.canManageCare) && !actor.isHired);
    const isSelf = actor.id === target.id || actor.userId === target.userId;
    const targetIsOwner = ownerUserId === target.userId;
    const targetIsMinor = isMinor(target.profile?.dateOfBirth);

    const data: ResolvedMemberUpdateData = {};
    let permissionsChanged = false;

    // `isHired` is its own field: a new app relabels without touching it. An
    // old app sends only `familyLabel` and keeps "caregiver = hired".
    const nextIsHired =
      !targetIsMinor &&
      (dto.isHired !== undefined
        ? dto.isHired
        : dto.familyLabel !== undefined
          ? resolveIsHired(dto.familyLabel, undefined)
          : Boolean(target.isHired));
    if (dto.isHired === true && targetIsMinor) {
      throw new BusinessRuleError(
        ErrorCode.MEMBER_ROLE_CHANGE_DENIED,
        'Người dưới 18 tuổi không thể làm người chăm sóc thuê',
      );
    }

    if (dto.familyLabel !== undefined) {
      if (!actorIsAdmin && !isSelf) {
        throw new ForbiddenError(
          'Chỉ quản lý chính thức mới được đổi nhãn thành viên khác',
          ErrorCode.MEMBER_ROLE_CHANGE_DENIED,
        );
      }
      if (targetIsOwner && !actorIsOwner) {
        throw new ForbiddenError(
          'Không thể thay đổi thông tin chủ nhóm',
          ErrorCode.FAMILY_OWNER_CANNOT_LEAVE,
        );
      }
      if (
        dto.familyLabel === 'caregiver' &&
        dto.isHired === undefined &&
        targetIsMinor
      ) {
        throw new BusinessRuleError(
          ErrorCode.MEMBER_ROLE_CHANGE_DENIED,
          'Người dưới 18 tuổi không thể làm người chăm sóc thuê',
        );
      }
      data.familyLabel = dto.familyLabel;
    }

    if (nextIsHired !== Boolean(target.isHired)) {
      if (targetIsOwner && !actorIsOwner) {
        throw new ForbiddenError(
          'Không thể thay đổi thông tin chủ nhóm',
          ErrorCode.FAMILY_OWNER_CANNOT_LEAVE,
        );
      }
      // Hiring status carries permissions: only an admin may change it, and
      // never for themselves (unless owner), or a hired caregiver could relabel
      // themselves into a full manager.
      if (
        !actorIsAdmin ||
        (!actorIsOwner && (isSelf || target.canManageCare))
      ) {
        throw new ForbiddenError(
          'Chỉ chủ nhóm hoặc quản lý chính thức mới được đổi nhãn Người chăm sóc thuê',
          ErrorCode.MEMBER_ROLE_CHANGE_DENIED,
        );
      }
      data.isHired = nextIsHired;
      if (nextIsHired) {
        data.canManageCare = true;
        data.careGrantedBy = actor.userId;
      } else if (!targetIsOwner) {
        // A former hired caregiver does not keep management rights; an admin
        // can grant them explicitly with canManageCare = true.
        data.canManageCare = false;
        data.careGrantedBy = null;
      }
      permissionsChanged = true;
    }

    if (dto.displayName !== undefined) {
      if (!actorIsAdmin && !isSelf) {
        throw new ForbiddenError(
          'Chỉ quản lý chính thức mới được đổi tên hiển thị của thành viên khác',
          ErrorCode.MEMBER_ROLE_CHANGE_DENIED,
        );
      }
      if (targetIsOwner && !actorIsOwner) {
        throw new ForbiddenError(
          'Không thể thay đổi thông tin chủ nhóm',
          ErrorCode.FAMILY_OWNER_CANNOT_LEAVE,
        );
      }
      data.displayName = dto.displayName;
    }

    if (dto.canManageCare !== undefined) {
      const currentManage = data.canManageCare ?? Boolean(target.canManageCare);
      if (dto.canManageCare !== currentManage) {
        if (dto.canManageCare === true) {
          if (!actorIsAdmin) {
            throw new ForbiddenError(
              'Chỉ chủ nhóm hoặc quản lý chính thức mới được cấp quyền quản lý',
              ErrorCode.MEMBER_ROLE_CHANGE_DENIED,
            );
          }
          if (targetIsMinor) {
            throw new BusinessRuleError(
              ErrorCode.MEMBER_ROLE_CHANGE_DENIED,
              'Người dưới 18 tuổi không thể có quyền quản lý',
            );
          }
          data.canManageCare = true;
          data.careGrantedBy = actor.userId;
        } else {
          if (targetIsOwner) {
            throw new ForbiddenError(
              'Chủ nhóm luôn có quyền quản lý; cần chuyển chủ nhóm trước',
              ErrorCode.FAMILY_OWNER_CANNOT_LEAVE,
            );
          }
          if (!actorIsOwner && !isSelf) {
            throw new ForbiddenError(
              'Chỉ chủ nhóm mới được thu quyền quản lý của người khác',
              ErrorCode.MEMBER_ROLE_CHANGE_DENIED,
            );
          }
          data.canManageCare = false;
          data.careGrantedBy = null;
        }
        permissionsChanged = true;
      }
    }

    if (dto.isCareRecipient !== undefined) {
      if (!actorIsAdmin) {
        throw new ForbiddenError(
          'Chỉ chủ nhóm hoặc quản lý chính thức mới được bật/tắt trạng thái cần được chăm sóc',
          ErrorCode.MEMBER_ROLE_CHANGE_DENIED,
        );
      }
      if (!actorIsOwner && (isSelf || targetIsOwner)) {
        throw new ForbiddenError(
          'Không thể tự bật hoặc tắt trạng thái cần được chăm sóc của chính mình',
          ErrorCode.MEMBER_ROLE_CHANGE_DENIED,
        );
      }
      if (targetIsMinor) {
        throw new BusinessRuleError(
          ErrorCode.MEMBER_ROLE_CHANGE_DENIED,
          'Người dưới 18 tuổi luôn ở trạng thái được chăm sóc theo tuổi',
        );
      }
      if (dto.isCareRecipient !== Boolean(target.isCareRecipient)) {
        data.isCareRecipient = dto.isCareRecipient;
        data.careRecipientSetBy = dto.isCareRecipient ? actor.userId : null;
        if (dto.isCareRecipient) {
          data.locationSharingEnabled = true;
        }
        permissionsChanged = true;
      }
    }

    for (const permission of MANAGER_PERMISSIONS) {
      const value = dto[permission];
      if (value === undefined) continue;
      if (!actorIsOwner || isSelf) {
        throw new ForbiddenError(
          'Chỉ chủ nhóm mới được đổi quyền của quản lý khác',
          ErrorCode.MEMBER_ROLE_CHANGE_DENIED,
        );
      }
      if (targetIsOwner) {
        throw new ForbiddenError(
          'Chủ nhóm luôn có đủ quyền',
          ErrorCode.MEMBER_ROLE_CHANGE_DENIED,
        );
      }
      // true is stored as null: "allowed with the manager role", as before.
      data[permission] = value ? null : false;
      permissionsChanged = true;
    }

    if (dto.careScopeMemberIds !== undefined) {
      if (!actorIsAdmin) {
        throw new ForbiddenError(
          'Chỉ chủ nhóm hoặc quản lý chính thức mới được đổi phạm vi chăm sóc',
          ErrorCode.MEMBER_ROLE_CHANGE_DENIED,
        );
      }
      if (!nextIsHired) {
        throw new BusinessRuleError(
          ErrorCode.CARE_SCOPE_INVALID,
          'Chỉ người chăm sóc thuê mới có phạm vi chăm sóc',
        );
      }
      data.careScopeMemberIds = dto.careScopeMemberIds;
      permissionsChanged = true;
    } else if (nextIsHired && !target.isHired && !targetIsOwner) {
      throw new BusinessRuleError(
        ErrorCode.CARE_SCOPE_INVALID,
        'Nhãn người chăm sóc thuê bắt buộc phải chọn ít nhất một người được chăm sóc',
      );
    } else if (!nextIsHired && target.isHired) {
      data.careScopeMemberIds = [];
      permissionsChanged = true;
    }

    if (dto.locationSharingEnabled !== undefined) {
      // Sharing is the member's own choice; care recipients are forced on by
      // the isCareRecipient branch above, not by toggling someone else's switch.
      if (!isSelf) {
        throw new ForbiddenError(
          'Chỉ chính thành viên mới được bật/tắt chia sẻ vị trí của mình',
          ErrorCode.MEMBER_ROLE_CHANGE_DENIED,
        );
      }
      const effectiveCareRecipientAfterUpdate =
        targetIsMinor ||
        (data.isCareRecipient !== undefined
          ? data.isCareRecipient
          : Boolean(target.isCareRecipient));
      if (
        dto.locationSharingEnabled === false &&
        effectiveCareRecipientAfterUpdate
      ) {
        throw new ForbiddenError(
          'Người được chăm sóc không thể tắt chia sẻ vị trí',
          ErrorCode.CARE_RECIPIENT_CANNOT_DISABLE_LOCATION_SHARING,
        );
      }
      data.locationSharingEnabled = dto.locationSharingEnabled;
    }

    return { data, permissionsChanged };
  }

  private assertMemberRemovalAllowed(
    actor: {
      id: string;
      userId: string;
      isHired?: boolean;
      family?: { ownerUserId: string };
    },
    target: {
      id: string;
      userId: string;
      canManageCare?: boolean;
      isCareRecipient?: boolean;
      profile?: { dateOfBirth?: Date | null };
    },
    ownerUserId: string | undefined,
  ) {
    if (target.userId === ownerUserId) {
      throw new ForbiddenError(
        'Không thể xóa chủ sở hữu gia đình',
        ErrorCode.FAMILY_OWNER_CANNOT_LEAVE,
      );
    }
    const actorIsOwner = actor.userId === ownerUserId;
    if (Boolean(target.canManageCare) && !actorIsOwner) {
      throw new ForbiddenError(
        'Chỉ chủ nhóm mới được xóa một quản lý khác',
        ErrorCode.MEMBER_ROLE_CHANGE_DENIED,
      );
    }
    if (
      actorIsOwner &&
      Boolean(actor.isHired) &&
      isEffectiveCareRecipient(target)
    ) {
      throw new ForbiddenError(
        'Chủ nhóm là người chăm sóc thuê không được xóa người được chăm sóc',
        ErrorCode.HIRED_OWNER_CANNOT_REMOVE_CARE_RECIPIENT,
      );
    }
  }

  private async notifyAllFamilyMembers(
    familyId: string,
    senderUserId: string,
    payload: {
      type: 'family_role_changed';
      title: string;
      message: string;
      english: { title: string; message: string };
      metadata: Record<string, unknown>;
    },
  ) {
    const recipientUserIds =
      await this.familiesRepository.listAcceptedFamilyMemberUserIds(familyId);
    await this.safeNotifyFamilyEvent({
      familyId,
      senderUserId,
      recipientUserIds,
      ...payload,
    });
  }

  /** Tells the invited user, so the invitation is not only on one screen. */
  private async notifyInvitation(
    targetUserId: string,
    actorUserId: string,
    invitation: {
      id: string;
      familyId: string;
      family?: { familyName?: string | null } | null;
    },
  ) {
    const familyName = invitation.family?.familyName?.trim();
    await this.safeNotifyFamilyEvent({
      familyId: invitation.familyId,
      senderUserId: actorUserId,
      recipientUserIds: [targetUserId],
      type: 'family_invitation',
      title: 'Lời mời vào gia đình',
      english: {
        title: 'Family invitation',
        message: `You have been invited to join ${familyName || 'a family'}. Open SafeNet to accept or decline.`,
      },
      message: familyName
        ? `Bạn được mời vào gia đình ${familyName}. Mở SafeNet để chấp nhận hoặc từ chối.`
        : 'Bạn được mời vào một gia đình. Mở SafeNet để chấp nhận hoặc từ chối.',
      metadata: {
        invitationId: invitation.id,
        familyId: invitation.familyId,
      },
    });
  }

  private async safeNotifyFamilyEvent(
    input: Parameters<NotificationsService['notifyFamilyEvent']>[0],
  ) {
    if (!this.notificationsService?.notifyFamilyEvent) return;
    try {
      await this.notificationsService.notifyFamilyEvent(input);
    } catch {
      this.logger.warn('Family notification persistence or delivery failed');
    }
  }

  private throwInvitationOutcome(
    outcome: 'not_found' | 'invalid_state',
  ): never {
    if (outcome === 'not_found') {
      throw new NotFoundError(
        'Không tìm thấy lời mời',
        ErrorCode.FAMILY_INVITATION_NOT_FOUND,
      );
    }
    throw new BusinessRuleError(
      ErrorCode.FAMILY_INVITATION_INVALID_STATE,
      'Lời mời không còn ở trạng thái chờ xử lý',
    );
  }

  private expiresAt(invitedAt: Date | null) {
    return invitedAt ? invitationExpiresAt(invitedAt) : null;
  }

  private isExpired(invitedAt: Date | null) {
    return !invitedAt || invitedAt < invitationCutoff(new Date());
  }

  private mapInvitation(
    member: Parameters<FamiliesService['mapMember']>[0] &
      Pick<
        ResolvedInvitationData,
        'invitationPhoneHint' | 'invitationEmailHint'
      >,
    ownerUserId?: string,
  ) {
    return {
      id: member.id,
      familyId: member.familyId,
      userId: member.userId,
      familyLabel: member.familyLabel,
      displayName: member.displayName,
      status: member.status,
      isOwner: ownerUserId === member.userId,
      isHired: Boolean(member.isHired),
      phone: member.invitationPhoneHint ?? null,
      email: member.invitationEmailHint ?? null,
      profile: {
        id: member.userId,
        fullName: member.displayName?.trim() || null,
        avatarUrl: null,
        gender: null,
      },
      invitedAt: member.invitedAt,
      expiresAt: this.expiresAt(member.invitedAt),
      isExpired: this.isExpired(member.invitedAt),
    };
  }

  private mapCallerMembershipSummary(
    membership: {
      id: string;
      userId: string;
      familyLabel: string;
      canManageCare?: boolean;
      isCareRecipient?: boolean;
      isHired?: boolean;
      isPrimary?: boolean;
      careScopes?: Array<{ targetMemberId: string }>;
      profile?: { dateOfBirth?: Date | null };
      family: { ownerUserId: string };
    } & Partial<Record<ManagerPermission, boolean | null>>,
  ) {
    const isHired = Boolean(membership.isHired);
    return {
      isPrimary: Boolean(membership.isPrimary),
      permissions: this.permissionsOf(membership),
      // The caller's own member id, for routes such as phone usage upload.
      memberId: membership.id,
      familyLabel: membership.familyLabel,
      isOwner: membership.family.ownerUserId === membership.userId,
      canManageCare: Boolean(membership.canManageCare),
      isCareRecipient: isEffectiveCareRecipient(membership),
      isMinor: isMinor(membership.profile?.dateOfBirth),
      isHired,
      careScopeMemberIds: isHired
        ? (membership.careScopes ?? []).map((scope) => scope.targetMemberId)
        : [],
    };
  }

  private mapFamily(family: {
    id: string;
    familyName: string;
    ownerUserId: string;
    avatarUrl: string | null;
    status: string | null;
    requireApproval?: boolean;
    createdAt: Date | null;
    updatedAt: Date | null;
  }) {
    return {
      id: family.id,
      familyName: family.familyName,
      ownerUserId: family.ownerUserId,
      avatarUrl: family.avatarUrl,
      status: family.status,
      requireApproval: family.requireApproval ?? true,
      createdAt: family.createdAt,
      updatedAt: family.updatedAt,
    };
  }

  private mapMember(
    member: {
      id: string;
      familyId: string;
      userId: string;
      familyLabel: string;
      displayName: string | null;
      status: string | null;
      canManageCare?: boolean;
      isCareRecipient?: boolean;
      isHired?: boolean;
      careScopes?: Array<{ targetMemberId: string }>;
      locationSharingEnabled: boolean | null;
      canViewLocation?: boolean | null;
      receivesAlerts?: boolean | null;
      canApproveMembers?: boolean | null;
      canManageZones?: boolean | null;
      invitedAt: Date | null;
      acceptedAt: Date | null;
      removedAt?: Date | null;
      createdAt: Date | null;
      updatedAt: Date | null;
      family?: { ownerUserId: string };
      profile: {
        id: string;
        fullName: string | null;
        avatarUrl: string | null;
        gender?: string | null;
        dateOfBirth?: Date | null;
      };
    },
    familyOwnerUserId?: string,
  ) {
    const accepted = member.status === 'accepted';
    const ownerUserId = familyOwnerUserId ?? member.family?.ownerUserId;
    const minor = isMinor(member.profile?.dateOfBirth);
    const effectiveCareRecipient = isEffectiveCareRecipient(member);
    const isHired = Boolean(member.isHired);
    return {
      id: member.id,
      familyId: member.familyId,
      userId: member.userId,
      familyLabel: member.familyLabel,
      displayName: member.displayName,
      status: member.status,
      isOwner: ownerUserId ? ownerUserId === member.userId : false,
      canManageCare: Boolean(member.canManageCare),
      isCareRecipient: effectiveCareRecipient,
      isMinor: minor,
      isUnder13: isUnder13(member.profile?.dateOfBirth),
      ageGroup: ageGroupOf(member.profile?.dateOfBirth),
      permissions: this.permissionsOf({
        ...member,
        family: ownerUserId ? { ownerUserId } : null,
      }),
      isHired,
      careScopeMemberIds: isHired
        ? (member.careScopes ?? []).map((scope) => scope.targetMemberId)
        : [],
      locationSharingEnabled: effectiveCareRecipient
        ? true
        : Boolean(member.locationSharingEnabled ?? true),
      invitedAt: member.invitedAt,
      acceptedAt: member.acceptedAt,
      createdAt: member.createdAt,
      updatedAt: member.updatedAt,
      profile: {
        id: member.profile.id,
        fullName: member.profile.fullName,
        avatarUrl: member.profile.avatarUrl,
        gender: accepted ? (member.profile.gender ?? null) : null,
      },
    };
  }

  /** What a member may do as a manager (02.9), as the checks apply it. */
  private permissionsOf(
    member: {
      userId: string;
      canManageCare?: boolean | null;
      family?: { ownerUserId: string } | null;
    } & Partial<Record<ManagerPermission, boolean | null>>,
  ) {
    return Object.fromEntries(
      MANAGER_PERMISSIONS.map((p) => [p, holdsPermission(member, p)]),
    ) as Record<ManagerPermission, boolean>;
  }

  private page(pagination: FamilyPaginationDto, total: number) {
    return {
      page: pagination.page,
      limit: pagination.limit,
      total,
      totalPages: Math.ceil(total / pagination.limit),
    };
  }
}
