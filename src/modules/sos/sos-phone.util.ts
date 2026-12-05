/**
 * Phones are stored in slightly different shapes (`+84912345678`,
 * `84912345678`, an old `0912345678`). The key compares them; the dialable
 * form is what the victim's phone texts or calls.
 */
export function phoneKey(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let digits = phone.replace(/[^\d]/g, '');
  // A Vietnamese local number (0 + 9 digits) is the same line as +84.
  if (!phone.trim().startsWith('+') && /^0\d{9}$/.test(digits)) {
    digits = `84${digits.slice(1)}`;
  }
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

export function dialablePhone(phone: string | null | undefined): string | null {
  const key = phoneKey(phone);
  return key ? `+${key}` : null;
}

/** Shown to people other than the SOS actor: only the last 3 digits. */
export function maskPhone(phone: string): string {
  const key = phoneKey(phone) ?? phone.replace(/[^\d]/g, '');
  return `${'*'.repeat(Math.max(key.length - 3, 0))}${key.slice(-3)}`;
}
