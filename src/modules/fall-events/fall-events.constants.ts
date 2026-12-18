export const FALL_EVENT_DEFAULT_LIMIT = 20;
export const FALL_EVENT_MAX_LIMIT = 100;

/** Phone clock skew a report's `detectedAt` may run ahead by. */
export const FALL_DETECTED_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
/** An offline phone may report late, but not a fall older than this. */
export const FALL_DETECTED_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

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
/** Every stored status, as the summary counts them. */
export const FALL_STATUSES = [
  'detected',
  'sos_sent',
  'confirmed_ok',
  'resolved',
  'false_alarm',
] as const;
export type FallStatus = (typeof FALL_STATUSES)[number];
/** What a care manager may set afterwards. */
export const FALL_REVIEW_STATUSES = ['resolved', 'false_alarm'] as const;
export type FallReviewStatus = (typeof FALL_REVIEW_STATUSES)[number];

/** How often the server looks for open falls whose alert write failed. */
export const FALL_NOTIFICATION_REPAIR_INTERVAL_MS = 30 * 1000;

/** Private Storage bucket of camera fall snapshots (service role only). */
export const FALL_SNAPSHOT_BUCKET = 'fall-snapshots';
/** Largest snapshot accepted; the bucket enforces the same limit. */
export const FALL_SNAPSHOT_MAX_BYTES = 512 * 1024;
/** How long a signed snapshot URL handed to the app stays valid. */
export const FALL_SNAPSHOT_URL_TTL_SECONDS = 10 * 60;
