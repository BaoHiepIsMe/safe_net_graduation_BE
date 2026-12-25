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
 * Match phones as units. Whitespace between a balance and an expiry date
 * must not turn them into a single subscriber number.
 */
export function redactUssdText(text: string): string {
  // Split only at labelled amounts. Do not let a balance join the following date.
  const amount =
    /(?:\btkc?|\bbalance|\bs[oố]\s*d[ưu])\s*[:=]?\s*(?:\d{1,3}(?:[., ]\d{3}){1,2}|\d{1,8})(?!\d)(?=\s*(?:vnd|đ|d\b|\d{1,2}[./-]\d{1,2}[./-]\d{2,4}(?!\d)|$))/giu;
  let result = '';
  let start = 0;
  for (const match of text.matchAll(amount)) {
    result += redactNumbers(text.slice(start, match.index)) + match[0];
    start = match.index + match[0].length;
  }
  return result + redactNumbers(text.slice(start));
}

const DAY = String.raw`(?:0?[1-9]|[12]\d|3[01])`;
const MONTH = String.raw`(?:0?[1-9]|1[0-2])`;
const YEAR = String.raw`(?:\d{4}|\d{2})`;
const FULL_DATE = `${DAY}[./-]${MONTH}[./-]${YEAR}`;
const PHONE = String.raw`(?:\+?84(?:[ .-]*\(0\))?|0)[ ./()-]*(?:[35789](?:[ ./()-]*\d){8}|2(?:[ ./()-]*\d){9})`;

/**
 * "TB", "SDT", "Thue bao"... announce a subscriber number, so digits after
 * them are one even when they are grouped like a date. The number must not
 * run into an amount ("TB 09/12/2026 20.000d").
 */
const LABELLED_PHONE = new RegExp(
  String.raw`(?<![\p{L}\d])((?:tb|sđt|sdt|đt|dt|thu[eê]\s*bao|(?:s[oố]\s*)?(?:đi[eệ]n|dien)\s*tho[aạ]i|phone)\s*[:=]?\s*)` +
    PHONE +
    String.raw`(?!\d|[.,]\d)`,
  'giu',
);

/** "090.000 31-12-2026": a short grouped amount right before a full date. */
const AMOUNT_BEFORE_DATE = String.raw`(?<![\d.,+/()-])(?<!\d )0\d{2}[.,]\d{3}(?=\s+${FULL_DATE}(?![\d-]|[./]\d))`;

function redactNumbers(text: string): string {
  // Consume a full domestic number before looking for dates inside it.
  // A standalone expiry beginning with 09 must not absorb the next amount.
  const domestic = new RegExp(
    String.raw`(${AMOUNT_BEFORE_DATE}|(?<![\d.-])${FULL_DATE}(?![\d-]|[./]\d)` +
      String.raw`(?!\s+\d{2}(?:\s+\d{2})?(?![\d.,/-])))|(?<!\d)${PHONE}(?!\d)`,
    'g',
  );
  return text
    .replace(LABELLED_PHONE, '$1[SO]')
    .replace(domestic, (_match, kept: string | undefined) => kept ?? '[SO]')
    .replace(
      /\+\d(?:[ ./()-]*\d){8,14}(?!\d)/g,
      (candidate, offset: number, source: string) => {
        const suffix = source.slice(offset);
        const boundary = suffix.search(
          /\s+(?=\d{1,3}(?:[.,]\d{3})+(?!\d)|\d{1,2}[./-]\d{1,2}[./-]\d{2,4}(?!\d))/,
        );
        if (
          boundary > 0 &&
          boundary < candidate.length &&
          candidate.slice(0, boundary).replace(/\D/g, '').length >= 9
        ) {
          return '[SO]' + candidate.slice(boundary);
        }
        return '[SO]';
      },
    )
    .replace(/(?<!\d)(?:\d{3,4}[ -]){2,}\d{3,4}(?!\d)|\d{9,}/g, '[SO]');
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
