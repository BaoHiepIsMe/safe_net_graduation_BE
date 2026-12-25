/** Time to finish the second step after the password. */
export const MFA_STAGE_MS = 10 * 60_000;
export const MFA_MAX_FAILURES = 5;
export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_WINDOW_MS = 15 * 60_000;
/** Activity is written at most this often. */
export const SESSION_TOUCH_MS = 30_000;
export const CSRF_HEADER = 'x-csrf-token';
/** Set by the page on its own refreshes: they do not keep a session alive. */
export const BACKGROUND_HEADER = 'x-admin-background';
