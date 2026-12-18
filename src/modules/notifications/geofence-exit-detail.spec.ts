import { geofenceExitDetail } from './geofence-exit-detail';

describe('geofenceExitDetail', () => {
  // 09:45 UTC is 16:45 in Asia/Ho_Chi_Minh.
  const leftAt = new Date('2026-12-18T09:45:00.000Z');

  it('gives the Vietnam clock time and the battery', () => {
    expect(geofenceExitDetail(leftAt, 78)).toBe('Rời lúc 16:45 · Pin 78%');
    expect(geofenceExitDetail(leftAt, 78, true)).toBe(
      'Left at 16:45 · Battery 78%',
    );
  });

  it('leaves the battery out when it is unknown or out of range', () => {
    expect(geofenceExitDetail(leftAt, null)).toBe('Rời lúc 16:45');
    expect(geofenceExitDetail(leftAt, undefined)).toBe('Rời lúc 16:45');
    expect(geofenceExitDetail(leftAt, 140)).toBe('Rời lúc 16:45');
  });
});
