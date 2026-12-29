/**
 * Why the callee's ringing UI must be dismissed. `accepted` means the call was
 * answered (possibly on another device) and must NOT be treated as a hang-up.
 */
export const CALL_ENDED_REASONS = [
  'accepted',
  'cancelled',
  'rejected',
  'missed',
] as const;
export type CallEndedReason = (typeof CALL_ENDED_REASONS)[number];

export const NOTIFICATION_CREATED_EVENT = 'notification.created';
export const NOTIFICATION_DEFAULT_LIMIT = 20;
export const NOTIFICATION_MAX_LIMIT = 100;
export const NOTIFICATION_SOURCE_GEOFENCE_EVENT = 'geofence_event';
export const NOTIFICATION_SOURCE_SOS_EVENT = 'sos_event';
export const NOTIFICATION_SOURCE_REMINDER_LOG = 'reminder_log';
export const NOTIFICATION_SOURCE_MESSAGE = 'message';
export const NOTIFICATION_SOURCE_CALL = 'call_log';
export const NOTIFICATION_SOURCE_LOCATION_SIGNAL = 'location_signal';
export const NOTIFICATION_SOURCE_FAMILY_MEMBER = 'family_member';
export const NOTIFICATION_SOURCE_CAMERA_LYING = 'camera_lying';
export const NOTIFICATION_SOURCE_CAMERA_MONITORING = 'camera_monitoring';
export const NOTIFICATION_SOURCE_FALL_EVENT = 'fall_event';
export const NOTIFICATION_SOURCE_SOS_DISPATCH = 'sos_dispatch';
export const NOTIFICATION_SOURCE_SIM_BALANCE_CHECK = 'sim_balance_check';
/** A member (family_members.id) turns 18 soon: one notice per care manager. */
export const NOTIFICATION_SOURCE_MEMBER_TURNING_ADULT =
  'family_member_turning_18';
/** A user (profiles.id) has just turned 18: one greeting. */
export const NOTIFICATION_SOURCE_PROFILE_TURNED_ADULT = 'profile_turned_18';
/** A date-of-birth change waiting for (or decided by) a care manager. */
export const NOTIFICATION_SOURCE_PROFILE_CHANGE_REQUEST =
  'profile_change_request';
/** An account that moved to another device (account_sessions.session_id). */
export const NOTIFICATION_SOURCE_ACCOUNT_SESSION = 'account_session';
/** Care managers hear about an 18th birthday this many days ahead. */
export const ADULT_NOTICE_DAYS = 30;
/** The greeting is still sent this many days after a missed birthday. */
export const ADULT_GREETING_GRACE_DAYS = 7;
export const AGE_MILESTONE_SWEEP_INTERVAL_MS = 60 * 60 * 1000;
export const AGE_MILESTONE_BATCH_SIZE = 100;
/** FCM attempts per device, the first ones inline and the rest by the retry sweep. */
export const NOTIFICATION_DELIVERY_MAX_ATTEMPTS = 6;
/**
 * Wait after failed attempt n (index n - 1) before the next one. The first
 * failure is retried at once, inline; later ones by
 * [NotificationRetrySchedulerService]: about 42 minutes in all.
 */
export const NOTIFICATION_DELIVERY_BACKOFF_MS = [
  0,
  30_000,
  2 * 60_000,
  10 * 60_000,
  30 * 60_000,
] as const;
/** A push older than this is not worth sending any more. */
export const NOTIFICATION_DELIVERY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const NOTIFICATION_RETRY_SWEEP_INTERVAL_MS = 30_000;
export const NOTIFICATION_RETRY_BATCH_SIZE = 50;
/**
 * A claimed delivery is hidden from other sweeps this long, enough for one
 * FCM call. A crashed instance's claims come back after it.
 */
export const NOTIFICATION_RETRY_LEASE_MS = 2 * 60_000;
export const NOTIFICATION_TRANSACTION_RETRY_LIMIT = 3;

export const NOTIFICATION_TYPES = [
  'geofence_enter',
  'geofence_exit',
  'sos_alert',
  'reminder',
  'message',
  'call_incoming',
  'location_signal_lost',
  'family_invitation',
  'family_join_request',
  'family_join_request_processed',
  'family_role_changed',
  'care_recipient_left',
  'fall_detected',
  'sos_sms_failed',
  'sim_balance_low',
  'member_turning_18',
  'member_turned_18',
  'dob_change_requested',
  'dob_change_decided',
  'dob_changed',
  'reminder_missed',
  'family_kin_link',
  'phone_time_limit',
  'phone_time_request',
  'phone_time_decided',
  'device_changed',
  'camera_monitoring',
  'camera_lying',
  'support_reply',
  'account_notice',
  'announcement',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];
