import { Prisma } from '../../generated/prisma/client';
import { safeNotificationSelect } from './notification-select';
import { notificationSettings, recipientText } from './notification-text';
import type { NotificationType } from './notifications.constants';

type Db = Prisma.TransactionClient;

export type CreatedNotifications = Array<{
  notification: Prisma.NotificationGetPayload<{
    select: typeof safeNotificationSelect;
  }>;
  recipientUserId: string;
}>;

/**
 * One notification per recipient for the source row ([source], [sourceId]);
 * a recipient who already has it is skipped, so a retry never duplicates.
 */
export async function createOnce(
  tx: Db,
  recipientIds: string[],
  input: {
    familyId: string | null;
    senderUserId: string | null;
    type: NotificationType;
    source: string;
    sourceId: string;
    title: string;
    message: string;
    english: { title: string; message: string };
    metadata: Record<string, unknown>;
  },
): Promise<CreatedNotifications> {
  if (recipientIds.length === 0) return [];
  const profiles = await tx.profile.findMany({
    where: { id: { in: recipientIds } },
    select: {
      id: true,
      UserSetting: notificationSettings,
      Device: {
        where: { isActive: true, fcmToken: { not: null } },
        select: { id: true },
      },
    },
    orderBy: { id: 'asc' },
  });
  const created: CreatedNotifications = [];
  for (const profile of profiles) {
    const existing = await tx.notification.findUnique({
      where: {
        recipient_user_id_related_table_related_id: {
          recipient_user_id: profile.id,
          related_table: input.source,
          related_id: input.sourceId,
        },
      },
      select: { id: true },
    });
    if (existing) continue;
    const notification = await tx.notification.create({
      data: {
        family_id: input.familyId,
        recipient_user_id: profile.id,
        sender_user_id: input.senderUserId,
        notification_type: input.type,
        ...recipientText(profile.UserSetting?.language, input),
        related_table: input.source,
        related_id: input.sourceId,
        metadata: input.metadata as Prisma.InputJsonValue,
      },
      select: safeNotificationSelect,
    });
    const pushEnabled = profile.UserSetting?.pushNotificationsEnabled !== false;
    if (pushEnabled && profile.Device.length > 0) {
      await tx.notificationDelivery.createMany({
        data: profile.Device.map((device) => ({
          notificationId: notification.id,
          deviceId: device.id,
        })),
        skipDuplicates: true,
      });
    }
    created.push({ notification, recipientUserId: profile.id });
  }
  return created;
}
