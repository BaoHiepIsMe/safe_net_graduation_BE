import { Prisma } from '../../generated/prisma/client';
import {
  effectiveCareRecipientWhere,
  findCareManagerUserIds,
  hasCareHistory,
} from '../families/care-scope.util';
import { authorizedSosRecipients } from '../sos/sos.repository';

const fallSelect = {
  id: true,
  family_id: true,
  member_id: true,
  camera_id: true,
  source_type: true,
  detected_at: true,
  FamilyMember: {
    select: {
      userId: true,
      displayName: true,
      profile: { select: { fullName: true } },
    },
  },
  Camera: {
    select: {
      name: true,
      monitoredMembers: {
        where: { member: { status: 'accepted' } },
        select: {
          memberId: true,
          member: { select: { userId: true } },
        },
      },
    },
  },
} satisfies Prisma.FallEventSelect;

/**
 * Who hears about a fall now, for creation, repair and push retry.
 * `recipientUserIds` get the alert; `fallViewerIds` are those who may also
 * open the fall itself. `earlierSosId` is set for a fall during an open SOS.
 */
export async function openFallRecipients(
  tx: Prisma.TransactionClient,
  fallEventId: string,
) {
  const event = await tx.fallEvent.findFirst({
    where: {
      id: fallEventId,
      status: 'detected',
      Family: { status: 'active' },
      OR: [
        {
          source_type: 'camera',
          camera_alerts_muted: false,
          Camera: { familyAlertsEnabled: true },
          OR: [{ member_id: null }, { FamilyMember: { status: 'accepted' } }],
        },
        {
          source_type: { not: 'camera' },
          FamilyMember: {
            status: 'accepted',
            ...effectiveCareRecipientWhere(),
          },
        },
      ],
    },
    select: fallSelect,
  });
  if (!event) return fallDuringSosRecipients(tx, fallEventId);

  const targets =
    event.member_id && event.FamilyMember
      ? [{ memberId: event.member_id, userId: event.FamilyMember.userId }]
      : (event.Camera?.monitoredMembers ?? []).map((m) => ({
          memberId: m.memberId,
          userId: m.member.userId,
        }));
  const managerUserIds = new Set<string>();
  for (const target of targets) {
    for (const id of await findCareManagerUserIds(
      tx,
      event.family_id,
      target,
    )) {
      managerUserIds.add(id);
    }
  }
  return {
    event,
    managerUserIds,
    recipientUserIds: managerUserIds,
    fallViewerIds: managerUserIds,
    earlierSosId: null,
  };
}

/**
 * A phone fall while an earlier SOS was still open: the server refused its
 * SOS, so that SOS announced something else. Everyone a new SOS would have
 * alerted hears about this fall. A fall announced by its own SOS gives null:
 * that SOS was pressed after the fall.
 */
async function fallDuringSosRecipients(
  tx: Prisma.TransactionClient,
  fallEventId: string,
) {
  const event = await tx.fallEvent.findFirst({
    where: {
      id: fallEventId,
      status: 'sos_sent',
      source_type: 'phone',
      Family: { status: 'active' },
      FamilyMember: { status: 'accepted' },
    },
    select: {
      ...fallSelect,
      FamilyMember: {
        select: {
          userId: true,
          displayName: true,
          isCareRecipient: true,
          canManageCare: true,
          isHired: true,
          profile: { select: { fullName: true, dateOfBirth: true } },
        },
      },
    },
  });
  const member = event?.FamilyMember;
  if (!event?.member_id || !event.detected_at || !member) return null;

  const actorUserId = member.userId;
  // At most one is open. Once it is closed, somebody dealt with the person.
  const sos = await tx.sosEvent.findFirst({
    where: { actorUserId, status: 'active' },
    select: { id: true, pressedAt: true, triggeredAt: true },
  });
  if (!sos || (sos.pressedAt ?? sos.triggeredAt) >= event.detected_at) {
    return null;
  }

  const managerUserIds = new Set(
    await findCareManagerUserIds(tx, event.family_id, {
      memberId: event.member_id,
      userId: actorUserId,
    }),
  );
  const alerted = await tx.sosRecipient.findMany({
    where: authorizedSosRecipients(sos.id, actorUserId),
    select: { recipientUserId: true },
  });
  return {
    event,
    managerUserIds,
    recipientUserIds: new Set([
      ...managerUserIds,
      ...alerted.map((row) => row.recipientUserId),
    ]),
    fallViewerIds: hasCareHistory(member) ? managerUserIds : new Set<string>(),
    earlierSosId: sos.id,
  };
}
