import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ServiceUnavailableError } from '../errors/app.error';

export type SealPurpose =
  'admin-session' | 'admin-csrf' | 'admin-login' | 'rating-comment';

/**
 * AES-256-GCM and HMAC with a key of its own per purpose, all derived from
 * ADMIN_DATA_KEY. A sealed value is bound to its row ([context]): copied to
 * another row it no longer opens. Format: `v1.<iv>.<tag>.<ciphertext>`.
 */
@Injectable()
export class DataSealer {
  constructor(private readonly config: ConfigService) {}

  seal(purpose: SealPurpose, context: string, plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(purpose), iv);
    cipher.setAAD(Buffer.from(context, 'utf8'));
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [
      'v1',
      ...[iv, cipher.getAuthTag(), data].map((part) =>
        part.toString('base64url'),
      ),
    ].join('.');
  }

  /** Null when the value was changed, moved or sealed with another key. */
  open(purpose: SealPurpose, context: string, sealed: string): string | null {
    const [version, iv, tag, data] = sealed.split('.');
    if (version !== 'v1' || !iv || !tag || data === undefined) return null;
    const key = this.key(purpose);
    try {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        Buffer.from(iv, 'base64url'),
      );
      decipher.setAAD(Buffer.from(context, 'utf8'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([
        decipher.update(Buffer.from(data, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      return null;
    }
  }

  mac(purpose: SealPurpose, value: string): string {
    return createHmac('sha256', this.key(purpose)).update(value).digest('hex');
  }

  private key(purpose: SealPurpose): Buffer {
    const master = Buffer.from(
      this.config.get<string>('admin.dataKey') ?? '',
      'base64',
    );
    if (master.length !== 32) throw new ServiceUnavailableError();
    return Buffer.from(hkdfSync('sha256', master, '', purpose, 32));
  }
}
