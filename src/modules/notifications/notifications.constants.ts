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
export const NOTIFICATION_SOURCE_FALL_EVENT = 'fall_event';
export const NOTIFICATION_DELIVERY_MAX_ATTEMPTS = 2;
export const NOTIFICATION_TRANSACTION_RETRY_LIMIT = 3;

export const NOTIFICATION_TYPES = [
  'geofence_enter',
  'geofence_exit',
  'sos_alert',
  'reminder',
  'message',
  'call_incoming',
  'location_signal_lost',
  'family_join_request',
  'family_join_request_processed',
  'family_role_changed',
  'care_recipient_left',
  'fall_detected',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];
