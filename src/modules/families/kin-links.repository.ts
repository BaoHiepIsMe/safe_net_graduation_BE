import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';

export const kinLinkSelect = {
  id: true,
  familyId: true,
  fromMemberId: true,
  toMemberId: true,
  kind: true,
  variant: true,
  spouseStatus: true,
  olderMemberId: true,
  halfSibling: true,
  declaredCode: true,
  note: true,
  status: true,
  replacesLinkId: true,
  createdBy: true,
  confirmedBy: true,
  createdAt: true,
  confirmedAt: true,
} as const;

export type KinLinkRow = Prisma.FamilyKinLinkGetPayload<{
  select: typeof kinLinkSelect;
}>;

export interface NewKinLink {
  fromMemberId: string;
  toMemberId: string;
  kind: string;
  variant: string | null;
  spouseStatus: string | null;
  olderMemberId: string | null;
  halfSibling: boolean;
  declaredCode: string | null;
  note?: string | null;
}

/** Data access for `family_kin_links`. */
@Injectable()
export class KinLinksRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Links of a family that are in force or waiting, oldest first. */
  listLinks(familyId: string) {
    return this.prisma.familyKinLink.findMany({
      where: { familyId, status: { in: ['confirmed', 'pending'] } },
      select: kinLinkSelect,
      orderBy: { createdAt: 'asc' },
    });
  }

  findLink(familyId: string, linkId: string) {
    return this.prisma.familyKinLink.findFirst({
      where: { id: linkId, familyId },
      select: kinLinkSelect,
    });
  }

  /** Accepted members with what the kinship engine needs. */
  listKinMembers(familyId: string) {
    return this.prisma.familyMember.findMany({
      where: { familyId, status: 'accepted' },
      select: {
        id: true,
        userId: true,
        isHired: true,
        canManageCare: true,
        familyLabel: true,
        displayName: true,
        family: { select: { familyName: true } },
        profile: {
          select: { gender: true, dateOfBirth: true, fullName: true },
        },
      },
    });
  }

  createLink(
    familyId: string,
    actorUserId: string,
    link: NewKinLink,
    options: { confirmed: boolean; replacesLinkId?: string | null },
  ) {
    const now = new Date();
    return this.prisma.familyKinLink.create({
      data: {
        familyId,
        ...link,
        status: options.confirmed ? 'confirmed' : 'pending',
        replacesLinkId: options.replacesLinkId ?? null,
        createdBy: actorUserId,
        confirmedBy: options.confirmed ? actorUserId : null,
        confirmedAt: options.confirmed ? now : null,
      },
      select: kinLinkSelect,
    });
  }

  /**
   * Puts a pending link in force. A replacement retires the link it replaces
   * first (one confirmed link per pair); a removal deletes that link, and the
   * proposal goes with it (ON DELETE CASCADE).
   */
  confirmLink(link: KinLinkRow, actorUserId: string) {
    return this.prisma.$transaction(async (tx) => {
      if (link.kind === 'removal') {
        await tx.familyKinLink.delete({ where: { id: link.replacesLinkId! } });
        return null;
      }
      if (link.replacesLinkId) {
        await tx.familyKinLink.update({
          where: { id: link.replacesLinkId },
          data: { status: 'replaced', updatedAt: new Date() },
        });
      }
      return tx.familyKinLink.update({
        where: { id: link.id },
        data: {
          status: 'confirmed',
          confirmedBy: actorUserId,
          confirmedAt: new Date(),
          updatedAt: new Date(),
        },
        select: kinLinkSelect,
      });
    });
  }

  /** A manager's edit: retire the old link and put the new one in force. */
  replaceNow(
    familyId: string,
    oldLinkId: string,
    actorUserId: string,
    link: NewKinLink,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // A proposal waiting on the old link is moot now.
      await tx.familyKinLink.deleteMany({
        where: { replacesLinkId: oldLinkId, status: 'pending' },
      });
      await tx.familyKinLink.update({
        where: { id: oldLinkId },
        data: { status: 'replaced', updatedAt: new Date() },
      });
      const now = new Date();
      return tx.familyKinLink.create({
        data: {
          familyId,
          ...link,
          status: 'confirmed',
          replacesLinkId: oldLinkId,
          createdBy: actorUserId,
          confirmedBy: actorUserId,
          confirmedAt: now,
        },
        select: kinLinkSelect,
      });
    });
  }

  /** A membership in any state (invited, requested, accepted). */
  findMember(familyId: string, memberId: string) {
    return this.prisma.familyMember.findFirst({
      where: { id: memberId, familyId },
      select: {
        id: true,
        userId: true,
        status: true,
        isHired: true,
        profile: { select: { gender: true, dateOfBirth: true } },
      },
    });
  }

  /** Pending links touching [memberId], oldest first. */
  listPendingFor(memberId: string) {
    return this.prisma.familyKinLink.findMany({
      where: {
        status: 'pending',
        OR: [{ fromMemberId: memberId }, { toMemberId: memberId }],
      },
      select: kinLinkSelect,
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Drops the proposals made for a membership that will not happen. */
  async deletePendingFor(memberId: string) {
    await this.prisma.familyKinLink.deleteMany({
      where: {
        status: 'pending',
        OR: [{ fromMemberId: memberId }, { toMemberId: memberId }],
      },
    });
  }

  async deleteLink(linkId: string) {
    await this.prisma.familyKinLink.delete({ where: { id: linkId } });
  }
}
