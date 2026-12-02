export const FALL_EVENT_DEFAULT_LIMIT = 20;
export const FALL_EVENT_MAX_LIMIT = 100;

/** Pushed to the person and their care managers when a fall is reported. */
export const FALL_EVENT_REPORTED_EVENT = 'fall.reported';
/** Pushed when a manager marks a fall handled or a false alarm. */
export const FALL_EVENT_UPDATED_EVENT = 'fall.updated';

/**
 * How the countdown on the phone ended. `sos_failed`: nobody answered but
 * the SOS never reached the server (refused, or unsent for an hour).
 */
export const FALL_REPORT_OUTCOMES = [
  'confirmed_ok',
  'sos_sent',
  'sos_failed',
] as const;

/** The stored status for each outcome; a failed SOS still needs a check. */
export const FALL_OUTCOME_STATUS = {
  confirmed_ok: 'confirmed_ok',
  sos_sent: 'sos_sent',
  sos_failed: 'detected',
} as const;

/** Falls a care manager still has to look at. */
export const FALL_OPEN_STATUSES = ['detected', 'sos_sent'] as const;
/** What a care manager may set afterwards. */
export const FALL_REVIEW_STATUSES = ['resolved', 'false_alarm'] as const;
