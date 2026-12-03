/**
 * Android notification channels the app creates. The id is sent as
 * `channel_id` so the app (and Android, for pushes it shows itself) puts the
 * notification in the right channel.
 */
export const PUSH_CHANNELS = [
  'emergency',
  'calls',
  'messages',
  'reminders',
] as const;
export type PushChannelId = (typeof PUSH_CHANNELS)[number];

export interface PushStyle {
  channelId: PushChannelId;
  /** High FCM priority, `apns-priority: 10` and iOS time-sensitive. */
  urgent: boolean;
  /**
   * Android gets a data-only message and draws the notification itself
   * (grouping, hiding the open conversation). iOS still gets an alert.
   */
  dataOnlyOnAndroid: boolean;
}

const EMERGENCY_TYPES = new Set([
  'sos_alert',
  'fall_detected',
  'geofence_enter',
  'geofence_exit',
  'location_signal_lost',
]);

/** How a persisted notification of [type] is pushed. */
export function pushStyleOf(type: string): PushStyle {
  if (EMERGENCY_TYPES.has(type)) {
    return { channelId: 'emergency', urgent: true, dataOnlyOnAndroid: false };
  }
  if (type === 'call_incoming') {
    return { channelId: 'calls', urgent: true, dataOnlyOnAndroid: true };
  }
  if (type === 'message') {
    return { channelId: 'messages', urgent: false, dataOnlyOnAndroid: true };
  }
  return { channelId: 'reminders', urgent: false, dataOnlyOnAndroid: false };
}

/** Metadata keys that point at the thing a tapped push should open. */
const ENTITY_ID_KEYS = [
  'sosEventId',
  'geofenceId',
  'reminderId',
  'reminderLogId',
  'conversationId',
  'messageId',
  'callId',
] as const;

/**
 * Ids copied from the notification metadata into the push data. `id` is the
 * main one for the type (falls back to the notification id). Coordinates and
 * free text never leave the metadata.
 */
export function pushIdsOf(
  type: string,
  notificationId: string,
  metadata: unknown,
): Record<string, string> {
  const meta =
    metadata && typeof metadata === 'object'
      ? (metadata as Record<string, unknown>)
      : {};
  const ids: Record<string, string> = {};
  for (const key of ENTITY_ID_KEYS) {
    const value = meta[key];
    if (typeof value === 'string' && value.length > 0) ids[key] = value;
  }
  const main =
    type === 'sos_alert'
      ? ids.sosEventId
      : type === 'geofence_enter' || type === 'geofence_exit'
        ? ids.geofenceId
        : type === 'reminder'
          ? ids.reminderId
          : type === 'message'
            ? ids.conversationId
            : type === 'call_incoming'
              ? ids.callId
              : undefined;
  return { ...ids, id: main ?? notificationId };
}
