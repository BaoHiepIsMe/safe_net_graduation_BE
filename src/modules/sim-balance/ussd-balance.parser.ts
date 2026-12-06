import {
  SIM_BALANCE_MAX_VND,
  USSD_SHAPE_MAX_LENGTH,
} from './sim-balance.constants';

export interface ParsedBalance {
  balanceVnd: number;
  /** `YYYY-MM-DD` when the reply states an expiry date. */
  expiresAt: string | null;
}

const MAIN_ACCOUNT =
  /(?:tkc|tk\s*chinh|tk\s*goc|tai\s*khoan\s*(?:chinh|goc)|so\s*du(?:\s*tai\s*khoan)?(?:\s*chinh)?|balance)\s*(?:la|:|=)?\s*(\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,]\d{1,2})?\s*(?:d|vnd|dong)\b/;
const EXPIRY =
  /(?:hsd|han\s*su\s*dung|het\s*han)\s*(?:la|:)?\s*(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/;

/** Lower case, no Vietnamese diacritics, `đ` as `d`. */
function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();
}

/**
 * Reads the main prepaid balance from a carrier's USSD reply (Viettel,
 * VinaPhone, MobiFone and others all name it "TKC", "TK chinh" or "So du").
 * Returns null when no main-account amount is stated.
 */
export function parseBalanceByRegex(text: string): ParsedBalance | null {
  const folded = fold(text);
  const amount = MAIN_ACCOUNT.exec(folded);
  if (!amount) return null;
  const balanceVnd = Number(amount[1].replace(/[.,]/g, ''));
  if (!Number.isSafeInteger(balanceVnd) || balanceVnd > SIM_BALANCE_MAX_VND) {
    return null;
  }
  return { balanceVnd, expiresAt: parseExpiry(folded) };
}

function parseExpiry(folded: string): string | null {
  const match = EXPIRY.exec(folded);
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  let year = Number(match[3]);
  if (year < 100) year += 2000;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

/**
 * Removes phone numbers and subscriber codes (any run of 9+ digits) before
 * the reply leaves for an outside AI service.
 */
export function redactUssdText(text: string): string {
  return text.replace(/\+?\d[\d ]{7,}\d/g, (run) =>
    run.replace(/\D/g, '').length >= 9 ? '[SO]' : run,
  );
}

/**
 * The "shape" of a reply nobody could read: every digit becomes `#`, so
 * amounts, dates and phone numbers are gone but the carrier's wording is
 * kept for writing a new pattern. Whitespace is collapsed and the result
 * capped at [USSD_SHAPE_MAX_LENGTH].
 */
export function ussdShape(text: string): string | null {
  const masked = text
    .replace(/\p{Nd}/gu, '#')
    .replace(/\s+/g, ' ')
    .trim();
  // By code point, like the VARCHAR limit, so no emoji is cut in half.
  const shape = Array.from(masked).slice(0, USSD_SHAPE_MAX_LENGTH).join('');
  return shape.length > 0 ? shape : null;
}
