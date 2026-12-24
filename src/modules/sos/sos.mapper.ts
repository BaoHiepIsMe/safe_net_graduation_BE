import { maskPhone } from './sos-phone.util';

/** The refined location when the actor sent one, else the trigger snapshot. */
export function bestSosLocation(row: any) {
  if (row.latestLatitude != null && row.latestLongitude != null) {
    return {
      latitude: Number(row.latestLatitude),
      longitude: Number(row.latestLongitude),
      accuracy: row.latestAccuracy ?? null,
      recordedAt: row.latestRecordedAt,
    };
  }
  if (row.latitude != null && row.longitude != null) {
    return {
      latitude: Number(row.latitude),
      longitude: Number(row.longitude),
      accuracy: row.locationAccuracy ?? null,
      recordedAt: row.locationRecordedAt,
    };
  }
  return null;
}

export function mapSosEvent(row: any, viewerUserId: string) {
  const location = bestSosLocation(row);
  return {
    id: row.id,
    clientRequestId:
      row.actorUserId === viewerUserId ? row.clientRequestId : null,
    status: row.status,
    actor: row.actor,
    sourceDevice: row.sourceDevice
      ? { id: row.sourceDevice.id, name: row.sourceDevice.deviceName }
      : null,
    message: row.note,
    location: {
      available: location !== null,
      latitude: location?.latitude ?? null,
      longitude: location?.longitude ?? null,
      accuracy: location?.accuracy ?? null,
      recordedAt: location?.recordedAt ?? null,
    },
    pressedAt: row.pressedAt ?? null,
    triggeredAt: row.triggeredAt,
    resolvedAt: row.resolvedAt,
    cancelledAt: row.cancelledAt,
    handledBy: row.handler ?? null,
    handledAt: row.handledAt ?? null,
    /** The care manager who ended it; null when the sender did. */
    resolvedBy: row.resolver ?? null,
  };
}

/**
 * People an SOS alerted: family members who got it in the app, plus contacts
 * outside the app texted by the sender's phone. Each person counts once.
 */
export function sosRecipientCount(row: {
  actorUserId: string;
  recipients?: Array<{ recipientUserId: string }>;
  dispatches?: Array<{ phone: string }>;
}) {
  const users = new Set(
    (row.recipients ?? [])
      .map((r) => r.recipientUserId)
      .filter((id) => id !== row.actorUserId),
  );
  const phones = new Set((row.dispatches ?? []).map((d) => d.phone));
  return users.size + phones.size;
}

export interface SosDispatchRow {
  id: string;
  channel: string;
  kind: string;
  round: number;
  phone: string;
  simSlot: number | null;
  status: string;
  errorCategory: string | null;
  attemptedAt: Date;
  targetUser: { id: string; fullName: string | null } | null;
  sosContact: { id: string; contactName: string } | null;
}

/** Only the SOS actor sees full numbers; everyone else the last 3 digits. */
export function mapSosDispatch(row: SosDispatchRow, viewerIsActor: boolean) {
  return {
    id: row.id,
    channel: row.channel,
    kind: row.kind,
    round: row.round,
    phone: viewerIsActor ? row.phone : maskPhone(row.phone),
    target: {
      userId: row.targetUser?.id ?? null,
      name: row.sosContact?.contactName ?? row.targetUser?.fullName ?? null,
      sosContactId: viewerIsActor ? (row.sosContact?.id ?? null) : null,
    },
    simSlot: row.simSlot,
    status: row.status,
    errorCategory: row.errorCategory,
    attemptedAt: row.attemptedAt,
  };
}
