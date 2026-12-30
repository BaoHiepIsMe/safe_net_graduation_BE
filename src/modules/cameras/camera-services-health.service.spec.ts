import type { ConfigService } from '@nestjs/config';
import { CameraServicesHealthService } from './camera-services-health.service';
import {
  type CameraHeartbeatDto,
  cameraHeartbeatSchema,
} from './dto/camera.dto';

const SECOND = 1000;
const MINUTE = 60 * SECOND;

const ai = (over = {}) =>
  ({
    service: 'ai',
    reading: 1,
    slow: 0,
    crashes24h: 0,
    pendingAlerts: 0,
    oldestPendingSeconds: 0,
    lostAlerts24h: 0,
    ...over,
  }) as CameraHeartbeatDto;
const gateway = (over = {}) =>
  ({
    service: 'gateway',
    streams: 1,
    diskFreePercent: 60,
    ...over,
  }) as CameraHeartbeatDto;

function create(serviceToken = 'x'.repeat(32)) {
  return new CameraServicesHealthService({
    get: () => serviceToken,
  } as unknown as ConfigService);
}

describe('CameraServicesHealthService', () => {
  const start = Date.now();

  it('distinguishes silent workers from older workers without an inventory', () => {
    const health = create();
    const now = Date.now();
    health.heard(gateway(), now + MINUTE);
    expect(health.silentSince(now + MINUTE)).toEqual({});
    expect(health.silentSince(now + 2 * MINUTE)).toEqual({
      ai: expect.any(Date),
    });
  });

  it('says nothing about a server without cameras', () => {
    const health = create('');
    expect(health.read(start + 60 * MINUTE).ai).toEqual({
      state: 'no_data',
      heardAt: null,
      problems: [],
    });
    expect(health.problemCount(start + 60 * MINUTE)).toBe(0);
  });

  it('waits after a start, then reports a service it never heard', () => {
    const health = create();
    expect(health.read(start + MINUTE).ai.state).toBe('no_data');
    expect(health.read(start + 3 * MINUTE).ai).toEqual({
      state: 'trouble',
      heardAt: null,
      problems: [{ code: 'silent', count: null }],
    });
    expect(health.problemCount(start + 3 * MINUTE)).toBe(2);
  });

  it('is fine while both report, and only silent once they stop', () => {
    const health = create();
    health.heard(ai({ crashes24h: 0 }), start);
    health.heard(gateway(), start);
    expect(health.read(start + MINUTE)).toMatchObject({
      ai: { state: 'ok', problems: [] },
      gateway: { state: 'ok', problems: [] },
    });
    health.heard(ai({ lostAlerts24h: 2 }), start);
    expect(health.read(start + 3 * MINUTE).ai.problems).toEqual([
      { code: 'silent', count: null },
    ]);
  });

  it('names what the services measured', () => {
    const health = create();
    health.heard(
      ai({
        slow: 1,
        crashes24h: 3,
        pendingAlerts: 2,
        oldestPendingSeconds: 200,
        lostAlerts24h: 1,
      }),
      start,
    );
    health.heard(gateway({ diskFreePercent: 0 }), start);
    const { ai: model, gateway: relay } = health.read(start);
    expect(model.problems).toEqual([
      { code: 'crashed', count: 3 },
      { code: 'slow', count: 1 },
      { code: 'alerts_waiting', count: 2 },
      { code: 'alerts_lost', count: 1 },
    ]);
    expect(relay.problems).toEqual([{ code: 'disk_low', count: 0 }]);
    expect(health.problemCount(start)).toBe(5);
  });

  it.each([0, 1, 9, 10])(
    'reports the actual free percentage at %i',
    (diskFreePercent) => {
      const health = create();
      health.heard(gateway({ diskFreePercent }), start);
      expect(health.read(start).gateway.problems).toEqual(
        diskFreePercent < 10
          ? [{ code: 'disk_low', count: diskFreePercent }]
          : [],
      );
    },
  );

  it.each([119999, 120000, 120001])('checks both services at %i ms', (ms) => {
    const health = create();
    health.heard(gateway(), start);
    health.heard(ai(), start);
    const snapshot = health.read(start + ms);
    const expected = ms < 120000 ? 'ok' : 'trouble';
    expect(snapshot.gateway.state).toBe(expected);
    expect(snapshot.ai.state).toBe(expected);
    expect(Object.keys(health.silentSince(start + ms))).toHaveLength(
      ms < 120000 ? 0 : 2,
    );
  });

  it('does not call an alert that was just made a problem', () => {
    const health = create();
    health.heard(ai({ pendingAlerts: 1, oldestPendingSeconds: 5 }), start);
    expect(health.read(start).ai.state).toBe('ok');
  });

  it('reports streams the AI does not read only once that lasts', () => {
    const health = create();
    const beat = (at: number, reading: number) => {
      health.heard(gateway({ streams: 2 }), start + at);
      health.heard(ai({ reading }), start + at);
    };
    beat(0, 1);
    expect(health.read(start).ai.state).toBe('ok');
    beat(MINUTE, 1);
    beat(2 * MINUTE, 1);
    expect(health.read(start + 2 * MINUTE).ai.problems).toEqual([
      { code: 'unread', count: 1 },
    ]);
    beat(3 * MINUTE, 2);
    expect(health.read(start + 3 * MINUTE).ai.state).toBe('ok');
  });
});

describe('cameraHeartbeatSchema', () => {
  it('takes both reports but rejects malformed fields', () => {
    expect(cameraHeartbeatSchema.safeParse(ai()).success).toBe(true);
    expect(cameraHeartbeatSchema.safeParse(gateway()).success).toBe(true);
    for (const bad of [
      ai({ cameraId: 'a' }),
      ai({ reading: -1 }),
      gateway({ diskFreePercent: 101 }),
      { service: 'other' },
    ]) {
      expect(cameraHeartbeatSchema.safeParse(bad).success).toBe(false);
    }
  });
});
