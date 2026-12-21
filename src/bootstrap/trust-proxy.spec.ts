import { parseTrustProxy } from './trust-proxy';

describe('parseTrustProxy', () => {
  it('is off when unset', () => {
    expect(parseTrustProxy(undefined)).toBeUndefined();
    expect(parseTrustProxy('  ')).toBeUndefined();
  });

  it('accepts a small hop count', () => {
    expect(parseTrustProxy('1')).toBe(1);
    expect(parseTrustProxy('0')).toBeNull();
    expect(parseTrustProxy('11')).toBeNull();
  });

  it('accepts Express names and addresses', () => {
    expect(parseTrustProxy('loopback')).toBe('loopback');
    expect(parseTrustProxy('loopback, 10.0.0.0/8, ::1')).toBe(
      'loopback,10.0.0.0/8,::1',
    );
  });

  it('refuses trusting every client and garbage', () => {
    expect(parseTrustProxy('true')).toBeNull();
    expect(parseTrustProxy('*')).toBeNull();
    expect(parseTrustProxy('loopback,')).toBeNull();
    expect(parseTrustProxy('evil.example.com')).toBeNull();
  });
});
