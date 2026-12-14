import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { secretMatches } from '../../common/utils/secret-compare.util';

/** Who may watch which camera stream, until when (unix seconds). */
export interface CameraViewClaims {
  cameraId: string;
  familyId: string;
  userId: string;
  exp: number;
}

const claimsSchema = z
  .object({
    cameraId: z.string().uuid(),
    familyId: z.string().uuid(),
    userId: z.string().uuid(),
    exp: z.number().int().positive(),
  })
  .strict();

const VERSION = 'v1';

function sign(payload: string, secret: string) {
  return createHmac('sha256', secret)
    .update(`${VERSION}.${payload}`)
    .digest('base64url');
}

/** `v1.<claims base64url>.<HMAC-SHA256 base64url>`. */
export function signCameraViewToken(
  claims: CameraViewClaims,
  secret: string,
): string {
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString(
    'base64url',
  );
  return `${VERSION}.${payload}.${sign(payload, secret)}`;
}

/** The claims of a genuine, unexpired token; otherwise null. */
export function verifyCameraViewToken(
  token: string | undefined | null,
  secret: string,
  nowMs: number = Date.now(),
): CameraViewClaims | null {
  if (!secret || typeof token !== 'string' || token.length > 1024) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== VERSION) return null;
  const [, payload, signature] = parts;
  if (!secretMatches(signature, sign(payload, secret))) return null;
  try {
    const parsed = claimsSchema.safeParse(
      JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')),
    );
    if (!parsed.success) return null;
    return parsed.data.exp * 1000 > nowMs ? parsed.data : null;
  } catch {
    return null;
  }
}
