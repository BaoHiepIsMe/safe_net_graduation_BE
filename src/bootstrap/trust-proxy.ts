/**
 * Express `trust proxy` from TRUST_PROXY, so `req.ip` (used by the rate
 * limiter) is the caller's address behind a reverse proxy such as Caddy or
 * Render. Without it every request shares the proxy's address and therefore
 * one rate-limit bucket.
 *
 * Accepted: a hop count (`1`..`10`), or Express names / addresses separated by
 * commas (`loopback`, `uniquelocal`, `10.0.0.0/8`, ...). `true` is refused: it
 * would trust any client-supplied X-Forwarded-For.
 */
export type TrustProxySetting = number | string;

const NAMED = new Set(['loopback', 'linklocal', 'uniquelocal']);
const ADDRESS = /^[0-9a-fA-F:.]+(\/\d{1,3})?$/;

export function parseTrustProxy(
  value: string | undefined,
): TrustProxySetting | undefined | null {
  const raw = value?.trim();
  if (!raw) return undefined;
  if (/^\d+$/.test(raw)) {
    const hops = Number(raw);
    return hops >= 1 && hops <= 10 ? hops : null;
  }
  const parts = raw.split(',').map((p) => p.trim());
  const valid = parts.every(
    (p) => p.length > 0 && (NAMED.has(p) || ADDRESS.test(p)),
  );
  return valid ? parts.join(',') : null;
}
