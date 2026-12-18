import { Prisma } from '../../generated/prisma/client';
import {
  effectiveCareRecipientWhere,
  findCareManagerUserIds,
} from '../families/care-scope.util';

/** Resolve current care permissions on initial creation, repair and push retry. */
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
    select: {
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
    },
  });
  if (!event) return null;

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
  return { event, managerUserIds };
}
