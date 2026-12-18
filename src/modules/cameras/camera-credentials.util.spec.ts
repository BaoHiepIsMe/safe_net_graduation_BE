import { randomBytes } from 'node:crypto';
import {
  openCameraLogin,
  parseCredentialKey,
  sealCameraLogin,
} from './camera-credentials.util';

const CAMERA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const login = { username: 'admin', password: 'Pa55:word.ê' };

describe('camera credential sealing', () => {
  const key = randomBytes(32);

  it('round-trips and never contains the password in clear', () => {
    const sealed = sealCameraLogin(key, CAMERA, login);
    expect(sealed.startsWith('v1.')).toBe(true);
    expect(sealed).not.toContain('Pa55');
    expect(sealed).not.toContain('admin');
    expect(openCameraLogin(key, CAMERA, sealed)).toEqual(login);
  });

  it('uses a fresh IV each time', () => {
    expect(sealCameraLogin(key, CAMERA, login)).not.toBe(
      sealCameraLogin(key, CAMERA, login),
    );
  });

  it('refuses another camera, another key or a tampered value', () => {
    const sealed = sealCameraLogin(key, CAMERA, login);
    expect(openCameraLogin(key, OTHER, sealed)).toBeNull();
    expect(openCameraLogin(randomBytes(32), CAMERA, sealed)).toBeNull();
    const parts = sealed.split('.');
    const flipped = Buffer.from(parts[3], 'base64url');
    flipped[0] ^= 1;
    parts[3] = flipped.toString('base64url');
    expect(openCameraLogin(key, CAMERA, parts.join('.'))).toBeNull();
    expect(openCameraLogin(key, CAMERA, 'garbage')).toBeNull();
    expect(openCameraLogin(key, CAMERA, 'v2.a.b.c')).toBeNull();
  });

  it('accepts only a 32-byte base64 key', () => {
    expect(parseCredentialKey(randomBytes(32).toString('base64'))).toHaveLength(
      32,
    );
    expect(parseCredentialKey(randomBytes(16).toString('base64'))).toBeNull();
    expect(parseCredentialKey('')).toBeNull();
    expect(parseCredentialKey(undefined)).toBeNull();
  });
});
