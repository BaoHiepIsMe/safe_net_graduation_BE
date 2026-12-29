import { Injectable } from '@nestjs/common';
import {
  DELETED_STATUS,
  PENDING_DELETION_STATUS,
} from '../../common/constants/account-status';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { UNSENT_MESSAGE_PLACEHOLDER } from '../chat/chat.constants';
import { DELETED_PROFILE_NAME } from './account.constants';

/**
 * Permanently erases an account once its 30-day wait has run out.
 *
 * The profile row stays, without any personal data: other people's chats,
 * calls and family records point at it, and those are theirs to keep.
 */
@Injectable()
export class AccountErasureRepository {
  constructor(private readonly prisma: PrismaService) {}

  async due(now: Date, take: number) {
    const rows = await this.prisma.profile.findMany({
      where: {
        accountStatus: PENDING_DELETION_STATUS,
        deletionDueAt: { lte: now },
        // Cannot happen while ownership stays with active accounts; if it
        // ever does, the family must not lose its owner.
        Family: { none: { status: 'active' } },
      },
      select: { id: true },
      orderBy: { deletionDueAt: 'asc' },
      take,
    });
    return rows.map((row) => row.id);
  }

  /** Storage objects only this account still uses. */
  async mediaPaths(userId: string) {
    const [messages, falls] = await Promise.all([
      this.prisma.message.findMany({
        where: { senderUserId: userId, mediaUrl: { not: null } },
        select: { mediaUrl: true },
        distinct: ['mediaUrl'],
      }),
      this.prisma.fallEvent.findMany({
        where: { FamilyMember: { userId }, image_url: { not: null } },
        select: { image_url: true },
      }),
    ]);
    const sent = messages.flatMap((row) => row.mediaUrl ?? []);
    // Someone else may have forwarded the file: their copy still needs it.
    const shared = new Set(
      (
        await this.prisma.message.findMany({
          where: {
            mediaUrl: { in: sent },
            senderUserId: { not: userId },
            deletedAt: null,
          },
          select: { mediaUrl: true },
        })
      ).map((row) => row.mediaUrl),
    );
    return {
      chat: sent.filter((path) => !shared.has(path)),
      falls: falls.flatMap((row) => row.image_url ?? []),
    };
  }

  /** False when the account is no longer waiting, such as after a sign-in. */
  erase(userId: string, now: Date) {
    return this.prisma.$transaction(
      async (tx) => {
        const { count } = await tx.profile.updateMany({
          where: {
            id: userId,
            accountStatus: PENDING_DELETION_STATUS,
            deletionDueAt: { lte: now },
          },
          data: {
            accountStatus: DELETED_STATUS,
            fullName: DELETED_PROFILE_NAME,
            email: null,
            phoneNumber: null,
            avatarUrl: null,
            dateOfBirth: null,
            gender: null,
            uiMode: 'adult',
            lastSeenAt: null,
            emailVerifiedAt: null,
            phoneVerifiedAt: null,
            passwordChangedAt: null,
            deletionDueAt: null,
            updatedAt: now,
          },
        });
        if (!count) return false;

        const members = (
          await tx.familyMember.findMany({
            where: { userId },
            select: { id: true },
          })
        ).map((row) => row.id);
        const devices = (
          await tx.device.findMany({ where: { userId }, select: { id: true } })
        ).map((row) => row.id);
        const ofMember = { memberId: { in: members } };

        // SOS and falls, with the notices other people got about them.
        const sos = await tx.sosEvent.findMany({
          where: { actorUserId: userId },
          select: { id: true },
        });
        const falls = await tx.fallEvent.findMany({
          where: { member_id: { in: members } },
          select: { id: true },
        });
        await tx.notificationDelivery.deleteMany({
          where: { deviceId: { in: devices } },
        });
        await tx.notification.deleteMany({
          where: {
            OR: [
              { recipient_user_id: userId },
              { sender_user_id: userId },
              { related_id: { in: [...sos, ...falls].map((row) => row.id) } },
            ],
          },
        });
        await tx.sosEvent.deleteMany({ where: { actorUserId: userId } });
        await tx.sosRecipient.deleteMany({
          where: { recipientUserId: userId },
        });
        await tx.fallEvent.deleteMany({
          where: { member_id: { in: members } },
        });

        // Chat: the text goes, the empty bubble stays in others' threads.
        // media_url must stay (DB check); its file was removed beforehand.
        // Call and "joined the group" rows carry no text of the user.
        const written = {
          senderUserId: userId,
          type: { notIn: ['call', 'system'] },
        };
        await tx.message.updateMany({
          where: written,
          data: { content: UNSENT_MESSAGE_PLACEHOLDER, deletedAt: now },
        });
        await tx.conversationMessagePin.deleteMany({
          where: { message: written },
        });
        await tx.messageReaction.deleteMany({ where: { userId } });
        await tx.conversationMember.updateMany({
          where: { userId, isActive: true },
          data: { isActive: false, removedAt: now },
        });
        await tx.callActiveParticipant.deleteMany({ where: { userId } });

        // Care records about this person.
        await tx.dailyStatusReport.deleteMany({
          where: { subjectUserId: userId },
        });
        // Resends and snoozes hold their log (ON DELETE RESTRICT).
        await tx.reminderResend.deleteMany({ where: { log: ofMember } });
        await tx.reminderLog.deleteMany({ where: ofMember });
        await tx.reminderTarget.deleteMany({ where: ofMember });
        await tx.reminderLog.updateMany({
          where: { completedByUserId: userId },
          data: { completedByName: DELETED_PROFILE_NAME },
        });
        await tx.reminder.updateMany({
          where: { creatorUserId: userId, targets: { none: {} } },
          data: { isActive: false, nextOccurrenceAt: null, updatedAt: now },
        });
        await tx.phoneUsageLog.deleteMany({
          where: { OR: [ofMember, { deviceId: { in: devices } }] },
        });
        await tx.phoneCommand.deleteMany({
          where: { OR: [ofMember, { targetDeviceId: { in: devices } }] },
        });
        await tx.phoneRule.deleteMany({ where: ofMember });
        await tx.phoneAppLimit.deleteMany({ where: ofMember });

        // Zones that watched only this person; others keep protecting.
        await tx.geofence.deleteMany({
          where: {
            GeofenceMember: {
              some: { member_id: { in: members } },
              every: { member_id: { in: members } },
            },
          },
        });

        // Leaves every family; scopes, kin links and zone states cascade.
        await tx.familyMember.deleteMany({ where: { userId } });
        await tx.sosContact.deleteMany({ where: { ownerUserId: userId } });
        await tx.locationShareViewer.deleteMany({
          where: { OR: [{ ownerUserId: userId }, { viewerUserId: userId }] },
        });
        await tx.profileChangeRequest.deleteMany({ where: { userId } });
        await tx.simBalanceCheck.deleteMany({ where: { userId } });
        await tx.conversationMessageHide.deleteMany({ where: { userId } });
        await tx.biometricSetting.deleteMany({ where: { userId } });
        await tx.userSetting.deleteMany({ where: { userId } });
        await tx.accountSession.deleteMany({ where: { userId } });
        await tx.loginChallenge.deleteMany({ where: { userId } });
        await tx.loginEmail.deleteMany({ where: { userId } });
        // What the user wrote to the SafeNet team, with the filtered copy,
        // notes, queued mail and the code staff knew the account by.
        await tx.appRating.deleteMany({ where: { userId } });
        await tx.adminMail.deleteMany({ where: { userId } });
        // Cases about this account, and those it reported that name nobody else.
        const tickets = await tx.supportTicket.findMany({
          where: { userId },
          select: { ref: true },
        });
        await tx.adminIncident.deleteMany({
          where: {
            OR: [
              { userId },
              {
                userId: null,
                ticketRef: { in: tickets.map((ticket) => ticket.ref) },
              },
            ],
          },
        });
        await tx.adminRestriction.deleteMany({ where: { userId } });
        await tx.adminApproval.deleteMany({ where: { userId } });
        await tx.supportTicket.deleteMany({ where: { userId } });
        await tx.adminAccountRef.deleteMany({ where: { userId } });
        // Location history cascades from the devices that recorded it.
        await tx.device.deleteMany({ where: { userId } });
        return true;
      },
      { timeout: 120_000 },
    );
  }
}
