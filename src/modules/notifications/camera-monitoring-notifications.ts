import type { Prisma } from '../../generated/prisma/client';
import { findCareManagerUserIds } from '../families/care-scope.util';
import {
  NOTIFICATION_SOURCE_CAMERA_LYING,
  NOTIFICATION_SOURCE_CAMERA_MONITORING,
} from './notifications.constants';
import { createOnce } from './source-notifications';

// Re-resolve membership, camera settings and hired-care scope on push retry.
export async function monitoringRecipients(
  tx: Prisma.TransactionClient,
  eventId: string,
) {
  return cameraRecipients(tx, { monitoringEventId: eventId });
}

export function lyingRecipients(
  tx: Prisma.TransactionClient,
  cameraId: string,
  floorConfigId: string,
) {
  return cameraRecipients(tx, {
    id: cameraId,
    vendor: 'dahua',
    floorConfigId,
    floorZones: { isEmpty: false },
  });
}

async function cameraRecipients(
  tx: Prisma.TransactionClient,
  condition: Prisma.CameraWhereInput,
) {
  const cameras = await tx.camera.findMany({
    where: {
      ...condition,
      status: 'active',
      family: { status: 'active' },
      familyAlertsEnabled: true,
      fallDetectionEnabled: true,
    },
    select: {
      familyId: true,
      name: true,
      monitoringStatus: true,
      monitoredMembers: {
        where: { member: { status: 'accepted' } },
        select: { memberId: true, member: { select: { userId: true } } },
      },
    },
  });
  const recipients = new Set<string>();
  for (const camera of cameras) {
    for (const target of camera.monitoredMembers) {
      const users = await findCareManagerUserIds(
        tx,
        camera.familyId,
        { memberId: target.memberId, userId: target.member.userId },
        { alertsOnly: true },
      );
      for (const id of users) recipients.add(id);
    }
  }
  return { cameras, recipients };
}

export async function createLyingNotifications(
  tx: Prisma.TransactionClient,
  alert: {
    cameraId: string;
    floorConfigId: string;
    clientRequestId: string;
    detectedAt: string;
  },
  now: Date,
) {
  const { cameraId, floorConfigId, clientRequestId, detectedAt } = alert;
  // A delayed outbox entry must not present an old observation as current.
  const age = now.getTime() - Date.parse(detectedAt);
  if (age > 300_000 || age < -60_000) return [];
  const { cameras, recipients } = await lyingRecipients(
    tx,
    cameraId,
    floorConfigId,
  );
  if (!cameras.length || !recipients.size) return [];
  const { familyId, name } = cameras[0];
  return createOnce(tx, [...recipients], {
    familyId,
    senderUserId: null,
    type: 'camera_lying',
    source: NOTIFICATION_SOURCE_CAMERA_LYING,
    sourceId: clientRequestId,
    title: 'Phát hiện người nằm bất thường',
    message:
      'Camera ' +
      name +
      ' ghi nhận có người nằm trong vùng sàn ít nhất 60 giây. Hãy mở camera để kiểm tra.',
    english: {
      title: 'Prolonged lying detected',
      message:
        'Camera ' +
        name +
        ' detected a person lying in the floor area for at least 60 seconds. Open the camera to check.',
    },
    metadata: { cameraId, floorConfigId, occurredAt: detectedAt },
  });
}

export async function createMonitoringNotifications(
  tx: Prisma.TransactionClient,
  eventId: string,
  now: Date,
) {
  const { cameras, recipients } = await monitoringRecipients(tx, eventId);
  if (!cameras.length || !recipients.size) return [];
  const { familyId, monitoringStatus: status, name } = cameras[0];
  const restored = status === 'protecting';
  const ai = status === 'ai_down';
  const gateway = status === 'gateway_down';
  const many = cameras.length > 1;
  const camera = many ? 'Một số camera' : 'Camera ' + name;
  const who = many ? 'Some cameras' : 'Camera ' + name;
  const subject = who + (many ? ' are' : ' is');
  return createOnce(tx, [...recipients], {
    familyId,
    senderUserId: null,
    type: 'camera_monitoring',
    source: NOTIFICATION_SOURCE_CAMERA_MONITORING,
    sourceId: eventId,
    title: restored
      ? 'Đã khôi phục giám sát'
      : gateway
        ? 'Giám sát camera bị gián đoạn'
        : ai
          ? 'AI camera tạm gián đoạn'
          : 'Camera mất kết nối',
    message: restored
      ? camera + ' đã hoạt động và phát hiện té ngã trở lại.'
      : gateway
        ? 'Gateway mất kết nối. Phát hiện té ngã qua camera đang gián đoạn.'
        : ai
          ? camera + ' vẫn truyền video nhưng AI đang tạm gián đoạn.'
          : camera + ' đã mất kết nối. Hãy kiểm tra nguồn điện và mạng.',
    english: {
      title: restored
        ? 'Monitoring restored'
        : gateway
          ? 'Camera monitoring interrupted'
          : ai
            ? 'Camera AI interrupted'
            : 'Camera disconnected',
      message: restored
        ? who + ' resumed fall detection.'
        : gateway
          ? 'The gateway is offline. Camera fall detection is interrupted.'
          : ai
            ? subject + ' still streaming. AI analysis is unavailable.'
            : subject + ' offline. Check power and network connectivity.',
    },
    metadata: { occurredAt: now.toISOString(), monitoringStatus: status },
  });
}
