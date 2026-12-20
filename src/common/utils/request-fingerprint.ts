import { createHash } from 'node:crypto';
import { ConflictError } from '../errors/app.error';

// DTOs have already been validated and normalized. Object key order is immaterial.
export function requestFingerprint(payload: object) {
  const json = JSON.stringify(payload, (_key, value: unknown): unknown =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
        )
      : value,
  );
  return createHash('sha256').update(json).digest('hex');
}

export function verifyFingerprint(saved: string | null, incoming: string) {
  if (saved && saved !== incoming) {
    throw new ConflictError('Request ID already used with different content');
  }
}
