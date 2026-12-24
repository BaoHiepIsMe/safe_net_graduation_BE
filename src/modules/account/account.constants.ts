export const DELETION_WAIT_DAYS = 30;
export const DELETION_SWEEP_INTERVAL_MS = 60 * 60 * 1000;
export const DELETION_BATCH_SIZE = 20;
export const DELETION_REASONS = [
  'rarely_used',
  'switching_account',
  'privacy',
  'other',
] as const;

export const CONTACT_CHANNELS = ['email', 'phone'] as const;
/** The provider sends one code a minute to the same account. */
export const CONTACT_CODE_RESEND_SECONDS = 60;

/** Newest rows kept per section, so one export stays a sane download. */
export const EXPORT_LOCATION_LIMIT = 50_000;
export const EXPORT_SECTION_LIMIT = 20_000;

export const DELETED_PROFILE_NAME = 'Tài khoản đã xóa';
export const AVATAR_BUCKET = 'avatars';
