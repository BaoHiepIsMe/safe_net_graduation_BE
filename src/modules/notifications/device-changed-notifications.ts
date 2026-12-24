import { isEffectiveCareRecipient } from '../../common/utils/age.util';
import { Prisma } from '../../generated/prisma/client';
import { findGuardianUserIds } from '../families/care-scope.util';
import { NOTIFICATION_SOURCE_ACCOUNT_SESSION } from './notifications.constants';
import { CreatedNotifications, createOnce } from './source-notifications';

/**
 * Tells the managers of a child or care recipient that their account now runs
 * on another device. Nobody hears about an adult who looks after themself.
 */
export async function createDeviceChangedNotifications(
  tx: Prisma.TransactionClient,
  sessionId: string,
  now: Date,
): Promise<CreatedNotifications> {
  const session = await tx.accountSession.findUnique({
    where: { sessionId },
    select: {
      userId: true,
      deviceName: true,
      startedAt: true,
      user: {
        select: {
          fullName: true,
          dateOfBirth: true,
          family_members_family_members_user_idToprofiles: {
            where: { status: 'accepted', family: { status: 'active' } },
            select: { id: true, familyId: true, isCareRecipient: true },
            orderBy: [{ acceptedAt: 'asc' }, { id: 'asc' }],
          },
        },
      },
    },
  });
  if (!session) return [];
  const { user } = session;
  const memberships = user.family_members_family_members_user_idToprofiles;
  const caredFor = memberships.some((membership) =>
    isEffectiveCareRecipient(
      {
        isCareRecipient: membership.isCareRecipient,
        dateOfBirth: user.dateOfBirth,
      },
      now,
    ),
  );
  if (!caredFor) return [];
  const guardianIds = await findGuardianUserIds(tx, session.userId);
  const name = user.fullName ?? 'Một thành viên';
  const who = user.fullName ?? 'A family member';
  return createOnce(tx, guardianIds, {
    familyId: memberships[0]?.familyId ?? null,
    senderUserId: session.userId,
    type: 'device_changed',
    source: NOTIFICATION_SOURCE_ACCOUNT_SESSION,
    sourceId: sessionId,
    title: `${name} đã đổi thiết bị`,
    message:
      `${name} đã chuyển sang ${session.deviceName ?? 'thiết bị khác'}. ` +
      'Máy cũ không còn được bảo vệ.',
    english: {
      title: `${who} changed device`,
      message:
        `${who} now uses ${session.deviceName ?? 'another device'}. ` +
        'The old device is no longer protected.',
    },
    metadata: {
      memberId: memberships[0]?.id,
      priority: 'normal',
      occurredAt: session.startedAt.toISOString(),
    },
  });
}
