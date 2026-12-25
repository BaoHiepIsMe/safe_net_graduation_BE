/**
 * Finds personal details in text users type for the SafeNet team. Fixed rules
 * only: no outside service reads the text. They cannot catch everything (a
 * person's name in an ordinary sentence, for one), so when a text shows signs
 * of details the rules cannot cut out cleanly, [redact] gives up on it.
 */
const HIDDEN = '[đã ẩn]';

const EMAIL =
  /[\p{L}\p{N}._%+-]+\s?@\s?[\p{L}\p{N}-]+(?:\s?\.\s?[\p{L}\p{N}-]+)+/gu;
const LINK =
  /\b(?:[a-z][a-z\d+.-]*:\/\/|www\.)\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|vn|net|org|info|io|me|app|gl|ly|link|xyz)\b(?:\/\S*)?/giu;
const COORDINATES =
  /[-+]?\d{1,3}[.,]\d{3,}\s*[,;/ ]\s*[-+]?\d{1,3}[.,]\d{3,}|\d{1,3}\s*°[^\n]{0,40}/gu;
/** Eight digits or more, however they are spaced: phones, cards, ID numbers. */
const LONG_NUMBER = /\+?\d(?:[\s().,/-]{0,3}\d){7,}/gu;
const HANDLE = /(?<![\p{L}\p{N}])@[\p{L}\p{N}_.]{3,}/gu;
/** Four to seven digits in a row may be a code; a year is let through. */
const SHORT_CODE = /(?<!\d)(?!(?:19|20)\d{2}(?!\d))\d{4,7}(?!\d)/gu;
/** Random-looking strings: tokens and keys. */
const TOKEN = /(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{20,}/gu;

const SECRET =
  /(?:mật\s*khẩu|mat\s*khau|password|passcode|\botp\b|mã\s*(?:pin|otp|xác\s*(?:thực|minh|nhận))|ma\s*(?:pin|otp|xac\s*(?:thuc|minh|nhan))|\bpin\b)(?:\s+(?:của\s+(?:tôi|em|mình)|cua\s+(?:toi|em|minh)|my))?\s*(?:là|la|is|:|=)\s*\S+|(?:\botp\b|mã\s*(?:pin|otp|xác\s*(?:thực|minh|nhận)))\D{0,12}\d{4,8}/iu;

/** Signs of an address, a person, health or a hidden contact. */
const PERSONAL = [
  /(?:địa\s*chỉ|dia\s*chi|nhà)\s+(?:nhà\s+)?(?:của\s+)?(?:tôi|em|mình|con|bé|mẹ|bố|ông|bà|toi|minh)\b/iu,
  /(?:số\s*nhà|so\s*nha|\bngõ|\bngách|\bhẻm|\bthôn|\bấp|tổ\s*dân\s*phố|căn\s*hộ|chung\s*cư)\s+\S/iu,
  /\d+\S*\s+(?:đường|phố|duong)\s/iu,
  /(?:[Pp]hường|[Qq]uận|[Hh]uyện|[Xx]ã)\s+(?:\p{Lu}|\d)/u,
  /(?:tên|ten)\s+(?:(?:của\s+)?(?:tôi|em|mình|con|cháu|bé|mẹ|bố)\s+)?(?:là|la)\s|(?:tôi|em|mình|con|cháu|bé|mẹ|bố|ông|bà|vợ|chồng)\s+(?:tôi\s+|em\s+|mình\s+)?tên\s|my\s+name\s+is/iu,
  /ung\s*thư|\bhiv\b|trầm\s*cảm|tự\s*(?:tử|sát|hại)|tâm\s*thần|xâm\s*hại|bạo\s*hành|động\s*kinh|bệnh\s*(?:án|của|tim|gan|thận)|chẩn\s*đoán/iu,
  /\bcccd\b|\bcmnd\b|căn\s*cước|hộ\s*chiếu|passport|biển\s*số/iu,
  /\(\s*(?:at|a\s*còng)\s*\)|a\s*còng|\bzalo\b|\btelegram\b|\bfacebook\b/iu,
  // A number spelled out: "không chín không ba…".
  /(?:(?:không|một|mốt|hai|ba|bốn|tư|năm|lăm|sáu|bảy|bẩy|tám|chín|khong|mot|bon|nam|sau|bay|tam|chin)[\s,.-]+){5,}/iu,
];

/** One form for full-width digits, lookalikes and invisible characters. */
function plain(text: string) {
  return text.normalize('NFKC').replace(/\p{Cf}/gu, '');
}

/**
 * [text] without contact details, links, coordinates and codes, or null when
 * it should not be shown to anyone but its author.
 */
export function redact(text: string): string | null {
  const source = plain(text);
  if (SECRET.test(source) || PERSONAL.some((sign) => sign.test(source))) {
    return null;
  }
  const cut = [
    EMAIL,
    LINK,
    COORDINATES,
    LONG_NUMBER,
    HANDLE,
    TOKEN,
    SHORT_CODE,
  ].reduce((current, pattern) => current.replace(pattern, HIDDEN), source);
  const rest = cut.replaceAll(HIDDEN, '');
  // Digits left in pieces may still be one number written to slip through.
  if ((rest.match(/\d/g) ?? []).length > 12 || rest.includes('@')) return null;
  return cut;
}

/** Whether [text] gives away a password or a code, which staff never need. */
export function carriesSecret(text: string): boolean {
  return SECRET.test(plain(text));
}

/** Whether [text] holds a web or e-mail address. */
export function carriesLink(text: string): boolean {
  const source = plain(text);
  return source.search(LINK) >= 0 || source.search(EMAIL) >= 0;
}

/** Line breaks kept, other control characters dropped, ends trimmed. */
export function cleanText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{Cc}\n\t]/gu, '')
    .trim();
}

/** Counts as the app does: one per Unicode code point. */
export function characters(text: string): number {
  return [...text].length;
}
