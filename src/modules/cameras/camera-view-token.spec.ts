import {
  signCameraViewToken,
  verifyCameraViewToken,
} from './camera-view-token';

const SECRET = 'k'.repeat(40);
const claims = {
  cameraId: '11111111-1111-4111-8111-111111111111',
  familyId: '22222222-2222-4222-8222-222222222222',
  userId: '33333333-3333-4333-8333-333333333333',
  exp: 2_000_000_000,
};
const now = (claims.exp - 60) * 1000;

describe('camera view token', () => {
  it('round-trips genuine claims', () => {
    const token = signCameraViewToken(claims, SECRET);
    expect(token.startsWith('v1.')).toBe(true);
    expect(verifyCameraViewToken(token, SECRET, now)).toEqual(claims);
  });

  it('rejects expiry, another secret and tampering', () => {
    const token = signCameraViewToken(claims, SECRET);
    expect(verifyCameraViewToken(token, SECRET, claims.exp * 1000)).toBeNull();
    expect(verifyCameraViewToken(token, 'z'.repeat(40), now)).toBeNull();
    const [, , signature] = token.split('.');
    const forged = Buffer.from(
      JSON.stringify({ ...claims, cameraId: claims.familyId }),
    ).toString('base64url');
    expect(
      verifyCameraViewToken(`v1.${forged}.${signature}`, SECRET, now),
    ).toBeNull();
  });

  it('rejects malformed input and an empty secret', () => {
    for (const token of ['', 'v1', 'v2.a.b', 'v1.a.b.c', null, undefined]) {
      expect(verifyCameraViewToken(token, SECRET, now)).toBeNull();
    }
    const token = signCameraViewToken(claims, SECRET);
    expect(verifyCameraViewToken(token, '', now)).toBeNull();
  });
});
