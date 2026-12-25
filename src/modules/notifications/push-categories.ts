/**
 * The push switches on "Cài đặt thông báo". The app keeps the same list
 * (`NotificationPref`) and the same mapping (`prefNameOfType`).
 */
export const PUSH_CATEGORIES = [
  'emergency',
  'location',
  'reminders',
  'messages',
  'system',
] as const;
export type PushCategory = (typeof PUSH_CATEGORIES)[number];

/**
 * Pushes a switch can never mute: the user must act on them or cannot
 * afford to miss them (calls, family and date-of-birth requests, a cared-for
 * member's phone that is no longer protected).
 */
const ALWAYS_PUSHED = new Set([
  'call_incoming',
  'call_ended',
  'family_join_request',
  'family_join_request_processed',
  'family_role_changed',
  'member_turning_18',
  'member_turned_18',
  'dob_changed',
  'dob_change_requested',
  'dob_change_decided',
  'device_changed',
  // An answer the user asked for, not system news.
  'support_reply',
  // What was decided about the account, and how to object.
  'account_notice',
]);

/** The switch that mutes a push of [type], or null when none can. */
export function pushCategoryOf(type: string): PushCategory | null {
  switch (type) {
    case 'sos_alert':
    case 'fall_detected':
    case 'sos_sms_failed':
      return 'emergency';
    case 'care_recipient_left':
      return 'system';
    case 'geofence_enter':
    case 'geofence_exit':
    case 'location_signal_lost':
      return 'location';
    case 'reminder':
    case 'reminder_missed':
      return 'reminders';
    case 'message':
      return 'messages';
    default:
      // New or unknown types count as system information.
      return ALWAYS_PUSHED.has(type) ? null : 'system';
  }
}

/** Whether the recipient turned off pushes of [type]. */
export function isPushMuted(
  type: string,
  mutedCategories: readonly string[] | null | undefined,
): boolean {
  const category = pushCategoryOf(type);
  return category !== null && (mutedCategories ?? []).includes(category);
}
