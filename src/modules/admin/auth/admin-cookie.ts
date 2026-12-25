import type { CookieOptions, Request, Response } from 'express';

/**
 * Host-only and unreadable to scripts. `__Host-` makes browsers refuse a
 * copy set by a subdomain or over HTTP, which plain localhost cannot use.
 */
export function cookieName(production: boolean) {
  return production ? '__Host-safenet_admin' : 'safenet_admin';
}

const options: CookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'strict',
  path: '/',
};

export function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) {
      const value = part.slice(at + 1).trim();
      return /^[\w-]{20,100}$/.test(value) ? value : null;
    }
  }
  return null;
}

export function setCookie(response: Response, name: string, value: string) {
  response.cookie(name, value, options);
}

export function clearCookie(response: Response, name: string) {
  response.clearCookie(name, options);
}
