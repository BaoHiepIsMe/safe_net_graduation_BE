export const SOS_DEFAULT_LIMIT = 20;
export const SOS_MAX_LIMIT = 100;
export const SOS_TRANSACTION_RETRY_LIMIT = 3;
export const SOS_CREATED_EVENT = 'sos.created';
export const SOS_RESOLVED_EVENT = 'sos.resolved';
export const SOS_CANCELLED_EVENT = 'sos.cancelled';
export const SOS_LOCATION_UPDATED_EVENT = 'sos.location_updated';
export const SOS_ACKNOWLEDGED_EVENT = 'sos.acknowledged';

/**
 * How long a phone may hold an SOS (no internet) before the server refuses
 * its `pressedAt`. The app drops queued SOS after 1 hour; the extra hour
 * absorbs a phone clock that runs behind.
 */
export const SOS_PRESSED_AT_MAX_AGE_MS = 2 * 60 * 60 * 1000;
/** A gap this long between press and arrival is called out as late. */
export const SOS_LATE_DELIVERY_THRESHOLD_MS = 2 * 60 * 1000;

export type SosStatus = 'active' | 'resolved' | 'cancelled';

/** SMS goes to at most this many family members (besides SOS contacts). */
export const SOS_SMS_FAMILY_LIMIT = 5;
/** Family members who receive the SMS are adults of working age. */
export const SOS_SMS_MIN_AGE = 18;
export const SOS_SMS_MAX_AGE = 60;
/** One dispatch report carries at most this many attempts. */
export const SOS_DISPATCH_BATCH_LIMIT = 50;

export type SosAlertTargetKind = 'sos_contact' | 'family_member';

/** How often the server looks for SOS alerts whose notification write failed. */
export const SOS_NOTIFICATION_REPAIR_INTERVAL_MS = 30 * 1000;
