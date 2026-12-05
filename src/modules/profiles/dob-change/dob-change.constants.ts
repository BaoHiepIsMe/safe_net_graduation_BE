/** A date-of-birth request nobody decided is dropped after this long. */
export const DOB_CHANGE_REQUEST_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const DOB_CHANGE_TRANSACTION_RETRY_LIMIT = 3;

export const DOB_CHANGE_REQUEST_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'cancelled',
] as const;
