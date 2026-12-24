export const LOGIN_CODE_TTL_MS = 10 * 60_000;
export const LOGIN_CODE_RESEND_MS = 60_000;
export const LOGIN_CODE_MAX_ATTEMPTS = 5;
/** Codes per account in 24 hours: guards the mail quota and slows guessing. */
export const LOGIN_CODE_DAILY_LIMIT = 10;
/** An SOS nobody else can end stops blocking a sign-in after this silence. */
export const SOS_BLOCK_WITHOUT_MANAGER_MS = 24 * 60 * 60_000;
/** Sends of the last 24 hours that only sign-in codes may use. */
export const MAIL_RESERVED_FOR_CODES = 100;
export const LOGIN_EMAIL_MAX_ATTEMPTS = 6;
export const LOGIN_EMAIL_SWEEP_INTERVAL_MS = 60_000;
export const LOGIN_EMAIL_BATCH_SIZE = 20;
/** Hides a claimed e-mail from other sweeps, longer than one send can take. */
export const LOGIN_EMAIL_LEASE_MS = 2 * 60_000;
export const DAY_MS = 24 * 60 * 60_000;
/** Told to the device that was signed out, before its socket closes. */
export const SESSION_REPLACED_EVENT = 'session.replaced';
