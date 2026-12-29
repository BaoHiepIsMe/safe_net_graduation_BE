import { Injectable } from '@nestjs/common';
import { PENDING_DELETION_STATUS } from '../../common/constants/account-status';
import { isMinor } from '../../common/utils/age.util';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { serializableWrite } from '../../infrastructure/database/serializable-write';
import {
  EXPORT_LOCATION_LIMIT,
  EXPORT_SECTION_LIMIT,
} from './account.constants';

const ACTIVE_MEMBERSHIP = {
  status: 'accepted',
  family: { status: 'active' },
} as const;

@Injectable()
export class AccountRepository {
  constructor(private readonly prisma: PrismaService) {}

  async security(userId: string) {
    const [profile, ownedFamilies] = await Promise.all([
      this.prisma.profile.findUniqueOrThrow({
        where: { id: userId },
        select: {
          emailVerifiedAt: true,
          phoneVerifiedAt: true,
          passwordChangedAt: true,
        },
      }),
      this.prisma.family.findMany({
        where: { ownerUserId: userId, status: 'active' },
        select: { id: true, familyName: true },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    return { ...profile, ownedFamilies };
  }

  async contactTaken(
    userId: string,
    contact: { email: string } | { phoneNumber: string },
  ) {
    return !!(await this.prisma.profile.findFirst({
      where: { ...contact, id: { not: userId } },
      select: { id: true },
    }));
  }

  async saveContact(
    userId: string,
    contact:
      | { email: string; emailVerifiedAt: Date | null }
      | { phoneNumber: string; phoneVerifiedAt: Date | null },
  ) {
    await this.prisma.profile.update({
      where: { id: userId },
      data: { ...contact, updatedAt: new Date() },
      select: { id: true },
    });
  }

  /**
   * Locks the account until [dueAt]; ownership and a running SOS are
   * rechecked in the same write.
   */
  requestDeletion(
    userId: string,
    now: Date,
    dueAt: Date,
    reason: string | null,
  ) {
    return serializableWrite(this.prisma, async (tx) => {
      const profile = await tx.profile.findUniqueOrThrow({
        where: { id: userId },
        select: { dateOfBirth: true },
      });
      const owned = await tx.family.findFirst({
        where: { ownerUserId: userId, status: 'active' },
        select: { id: true },
      });
      if (owned) return 'owner' as const;
      // Signing out would stop the SOS's position updates, SMS and calls.
      const sos = await tx.sosEvent.findFirst({
        where: { actorUserId: userId, status: 'active' },
        select: { id: true },
      });
      if (sos) return 'sos_active' as const;
      // The same rule as leaving a family: a child cannot end the care.
      if (
        isMinor(profile.dateOfBirth, now) &&
        (await tx.familyMember.findFirst({
          where: { userId, ...ACTIVE_MEMBERSHIP },
          select: { id: true },
        }))
      ) {
        return 'child' as const;
      }
      await tx.profile.update({
        where: { id: userId },
        data: {
          accountStatus: PENDING_DELETION_STATUS,
          deletionRequestedAt: now,
          deletionDueAt: dueAt,
          deletionReason: reason,
          updatedAt: now,
        },
        select: { id: true },
      });
      return 'requested' as const;
    });
  }

  /** Everything the user created or that was recorded about them. */
  async exportData(userId: string) {
    const take = EXPORT_SECTION_LIMIT;
    const [
      profile,
      settings,
      families,
      devices,
      locations,
      messages,
      calls,
      sosEvents,
      sosContacts,
      fallEvents,
      zoneEvents,
      dailyReports,
      supportTickets,
      restrictions,
    ] = await Promise.all([
      this.prisma.profile.findUniqueOrThrow({
        where: { id: userId },
        select: {
          fullName: true,
          email: true,
          phoneNumber: true,
          dateOfBirth: true,
          gender: true,
          avatarUrl: true,
          createdAt: true,
        },
      }),
      this.prisma.userSetting.findUnique({
        where: { userId },
        omit: { userId: true },
      }),
      this.prisma.familyMember.findMany({
        where: { userId, status: 'accepted' },
        select: {
          familyLabel: true,
          displayName: true,
          acceptedAt: true,
          family: { select: { familyName: true, status: true } },
        },
      }),
      this.prisma.device.findMany({
        where: { userId },
        select: {
          deviceName: true,
          platform: true,
          operatingSystem: true,
          createdAt: true,
          lastSeenAt: true,
        },
      }),
      this.prisma.location.findMany({
        where: { userId },
        select: {
          latitude: true,
          longitude: true,
          accuracy: true,
          recordedAt: true,
        },
        orderBy: { recordedAt: 'desc' },
        take: EXPORT_LOCATION_LIMIT,
      }),
      this.prisma.message.findMany({
        where: { senderUserId: userId, deletedAt: null },
        select: {
          conversationId: true,
          type: true,
          content: true,
          createdAt: true,
          editedAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take,
      }),
      this.prisma.callLog.findMany({
        where: { OR: [{ callerUserId: userId }, { calleeUserId: userId }] },
        select: {
          callType: true,
          status: true,
          createdAt: true,
          durationSeconds: true,
        },
        orderBy: { createdAt: 'desc' },
        take,
      }),
      this.prisma.sosEvent.findMany({
        where: { actorUserId: userId },
        select: {
          status: true,
          triggeredAt: true,
          resolvedAt: true,
          cancelledAt: true,
          latitude: true,
          longitude: true,
          note: true,
        },
        orderBy: { triggeredAt: 'desc' },
        take,
      }),
      this.prisma.sosContact.findMany({
        where: { ownerUserId: userId },
        omit: { id: true, ownerUserId: true, contactUserId: true },
      }),
      this.prisma.fallEvent.findMany({
        where: { FamilyMember: { userId } },
        select: {
          source_type: true,
          status: true,
          detected_at: true,
          resolved_at: true,
          latitude: true,
          longitude: true,
          note: true,
        },
        orderBy: { detected_at: 'desc' },
        take,
      }),
      this.prisma.geofenceEvent.findMany({
        where: { FamilyMember: { userId } },
        select: {
          event_type: true,
          detected_at: true,
          latitude: true,
          longitude: true,
        },
        orderBy: { detected_at: 'desc' },
        take,
      }),
      this.prisma.dailyStatusReport.findMany({
        where: { subjectUserId: userId },
        select: { reportDate: true, summary: true },
        orderBy: { reportDate: 'desc' },
        take,
      }),
      this.prisma.supportTicket.findMany({
        where: { userId },
        select: {
          ref: true,
          category: true,
          status: true,
          createdAt: true,
          messages: {
            select: { author: true, body: true, createdAt: true },
            orderBy: { createdAt: 'asc' },
          },
        },
        orderBy: { createdAt: 'desc' },
        take,
      }),
      this.prisma.adminRestriction.findMany({
        where: { userId },
        select: {
          ref: true,
          level: true,
          features: true,
          reasonCode: true,
          startsAt: true,
          endsAt: true,
          liftedAt: true,
        },
        orderBy: { startsAt: 'desc' },
        take,
      }),
    ]);
    return {
      profile,
      settings,
      families,
      devices,
      locations,
      messages,
      calls,
      sosEvents,
      sosContacts,
      fallEvents,
      zoneEvents,
      dailyReports,
      supportTickets,
      restrictions,
    };
  }
}
