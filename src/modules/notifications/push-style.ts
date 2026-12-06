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
  'geofence_enter',
  'geofence_exit',
  'location_signal_lost',
]);

/**
 * Alarms the Android app draws itself as a full-screen, repeating alert over
 * the lock screen (a system-drawn notification cannot do that).
 */
const FULL_SCREEN_ALARM_TYPES = new Set([
  'sos_alert',
  'fall_detected',
  'sos_sms_failed',
]);

/** How a persisted notification of [type] is pushed. */
export function pushStyleOf(type: string): PushStyle {
  if (FULL_SCREEN_ALARM_TYPES.has(type)) {
    return { channelId: 'emergency', urgent: true, dataOnlyOnAndroid: true };
  }
  if (EMERGENCY_TYPES.has(type)) {
    return { channelId: 'emergency', urgent: true, dataOnlyOnAndroid: false };
  }
  if (type === 'call_incoming') {
    return { channelId: 'calls', urgent: true, dataOnlyOnAndroid: true };
  }
  if (type === 'message') {
    return { channelId: 'messages', urgent: false, dataOnlyOnAndroid: true };
  }
  // A due reminder (e.g. medicine) must not wait for Android Doze.
  if (type === 'reminder') {
    return { channelId: 'reminders', urgent: true, dataOnlyOnAndroid: false };
  }
  return { channelId: 'reminders', urgent: false, dataOnlyOnAndroid: false };
}

/** Metadata keys that point at the thing a tapped push should open. */
const ENTITY_ID_KEYS = [
  'memberId',
  'sosEventId',
  'fallEventId',
  'geofenceId',
  'reminderId',
  'reminderLogId',
  'conversationId',
  'messageId',
  'callId',
  'requestId',
] as const;

/** The metadata key of the thing each type's push opens. */
const MAIN_ID_KEY: Partial<Record<string, (typeof ENTITY_ID_KEYS)[number]>> = {
  sos_alert: 'sosEventId',
  sos_sms_failed: 'sosEventId',
  fall_detected: 'fallEventId',
  location_signal_lost: 'memberId',
  sim_balance_low: 'memberId',
  member_turning_18: 'memberId',
  dob_change_requested: 'requestId',
  geofence_enter: 'geofenceId',
  geofence_exit: 'geofenceId',
  reminder: 'reminderId',
  message: 'conversationId',
  call_incoming: 'callId',
};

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
  const mainKey = MAIN_ID_KEY[type];
  const main = mainKey ? ids[mainKey] : undefined;
  return { ...ids, id: main ?? notificationId };
}
