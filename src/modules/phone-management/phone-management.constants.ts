export const PHONE_DEFAULT_LIMIT = 20;
export const PHONE_MAX_LIMIT = 100;
export const PHONE_MAX_HISTORY_DAYS = 31;
export const PHONE_COMMAND_TYPES = [
  'lock',
  'unlock',
  'ring',
  'stop_ring',
  'warning',
  'locate',
] as const;
/** "Làm mới vị trí ngay" reaches at most this many of a member's phones. */
export const LOCATE_MAX_DEVICES = 3;
export const PHONE_COMMAND_STATUSES = [
  'pending',
  'sent',
  'completed',
  'failed',
] as const;
export const PHONE_ACK_STATUSES = ['completed', 'failed'] as const;
export const PHONE_TRANSACTION_RETRY_LIMIT = 3;
/** Most apps one child may have a per-app limit on at a time. */
export const PHONE_APP_LIMIT_MAX = 50;
