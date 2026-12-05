/** Below this the morning check alerts the user's managers (plan 2.1). */
export const SIM_BALANCE_LOW_THRESHOLD_VND = 10_000;
/** This many failed mornings in a row also alert the managers. */
export const SIM_BALANCE_FAILED_DAYS_ALERT = 2;
/** A USSD reply is at most a few screens of text. */
export const USSD_TEXT_MAX_LENGTH = 640;
/** Stored shape of an unreadable reply (digits masked), for new patterns. */
export const USSD_SHAPE_MAX_LENGTH = 160;
/** Higher than any real prepaid balance; anything above is a misread. */
export const SIM_BALANCE_MAX_VND = 100_000_000;
export const GEMINI_TIMEOUT_MS = 8_000;
/** Below this the AI answer is treated as unreadable. */
export const GEMINI_MIN_CONFIDENCE = 0.6;

export type SimBalanceStatus = 'ok' | 'low' | 'failed';
export type SimBalanceSource = 'regex' | 'ai';
