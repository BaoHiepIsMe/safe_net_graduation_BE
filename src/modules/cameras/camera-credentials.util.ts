import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM sealing of a gateway camera's login, bound to its camera id
 * (as associated data) so a sealed value copied to another row fails to
 * open. Format: `v1.<iv>.<tag>.<ciphertext>`, base64url parts.
 */
const VERSION = 'v1';
const IV_BYTES = 12;
const KEY_BYTES = 32;

export interface CameraLogin {
  username: string;
  password: string;
}

/** The 32-byte key from base64 (or base64url); null when unusable. */
export function parseCredentialKey(value: string | undefined): Buffer | null {
  if (!value) return null;
  const key = Buffer.from(value.trim(), 'base64');
  return key.length === KEY_BYTES ? key : null;
}

export function sealCameraLogin(
  key: Buffer,
  cameraId: string,
  login: CameraLogin,
): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(cameraId, 'utf8'));
  const plain = Buffer.from(JSON.stringify(login), 'utf8');
  const data = Buffer.concat([cipher.update(plain), cipher.final()]);
  return [
    VERSION,
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    data.toString('base64url'),
  ].join('.');
}

/** The login, or null when the value is malformed, tampered or foreign. */
export function openCameraLogin(
  key: Buffer,
  cameraId: string,
  sealed: string,
): CameraLogin | null {
  const parts = sealed.split('.');
  if (parts.length !== 4 || parts[0] !== VERSION) return null;
  try {
    const [, iv, tag, data] = parts;
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(iv, 'base64url'),
    );
    decipher.setAAD(Buffer.from(cameraId, 'utf8'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(data, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
    const value: unknown = JSON.parse(plain);
    if (
      typeof value === 'object' &&
      value !== null &&
      typeof (value as CameraLogin).username === 'string' &&
      typeof (value as CameraLogin).password === 'string'
    ) {
      const { username, password } = value as CameraLogin;
      return { username, password };
    }
    return null;
  } catch {
    return null;
  }
}
