import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { CameraHeartbeatDto } from './dto/camera.dto';
import { SILENT_MS, type SilentSince } from './camera-monitoring';

/** A camera that just came online needs a moment before the AI reads it. */
const UNREAD_MS = 2 * 60_000;
const WAITING_SECONDS = 2 * 60;
const DISK_LOW_PERCENT = 10;

type Beat<S extends CameraHeartbeatDto['service']> = Extract<
  CameraHeartbeatDto,
  { service: S }
>;

export type CameraProblemCode =
  | 'silent'
  | 'crashed'
  | 'unread'
  | 'slow'
  | 'alerts_waiting'
  | 'alerts_lost'
  | 'disk_low';

/** [count] is how many, or for `disk_low` the percentage left. */
export interface CameraProblem {
  code: CameraProblemCode;
  count: number | null;
}

export interface CameraServiceHealth {
  state: 'ok' | 'trouble' | 'no_data';
  heardAt: Date | null;
  problems: CameraProblem[];
}

/**
 * What the camera gateway and the fall AI last said about themselves, for the
 * staff portal. Kept in memory: a new report comes every 30 seconds, and an
 * old one is worth nothing. Totals only, never a camera, family or person.
 */
@Injectable()
export class CameraServicesHealthService {
  private readonly startedAt = Date.now();
  private ai?: { at: number; beat: Beat<'ai'> };
  private gateway?: { at: number; beat: Beat<'gateway'> };
  private unreadSince: number | null = null;

  constructor(private readonly config: ConfigService) {}

  heard(beat: CameraHeartbeatDto, now = Date.now()) {
    // The portal needs totals only. Keep stream inventories out of it.
    if (beat.service === 'ai')
      this.ai = { at: now, beat: { ...beat, activeCameraIds: undefined } };
    else
      this.gateway = { at: now, beat: { ...beat, activeCameraIds: undefined } };
    this.unreadSince = this.unread(now) > 0 ? (this.unreadSince ?? now) : null;
  }

  silentSince(now: number): SilentSince {
    const silent: SilentSince = {};
    for (const service of ['gateway', 'ai'] as const) {
      const last = this[service]?.at ?? this.startedAt;
      if (now - last >= SILENT_MS) silent[service] = new Date(last);
    }
    return silent;
  }

  read(now = Date.now()) {
    return {
      ai: this.judge(this.ai, now, (beat) => [
        { code: 'crashed', count: beat.crashes24h },
        {
          code: 'unread',
          count:
            this.unreadSince !== null && now - this.unreadSince >= UNREAD_MS
              ? this.unread(now)
              : 0,
        },
        { code: 'slow', count: beat.slow },
        {
          code: 'alerts_waiting',
          count:
            beat.oldestPendingSeconds >= WAITING_SECONDS
              ? beat.pendingAlerts
              : 0,
        },
        { code: 'alerts_lost', count: beat.lostAlerts24h },
      ]),
      gateway: this.judge(this.gateway, now, (beat) =>
        beat.diskFreePercent < DISK_LOW_PERCENT
          ? // Zero percent left is a problem too.
            [{ code: 'disk_low', count: Math.max(beat.diskFreePercent, 1) }]
          : [],
      ),
    };
  }

  problemCount(now = Date.now()) {
    const { ai, gateway } = this.read(now);
    return ai.problems.length + gateway.problems.length;
  }

  /** Streams with fall detection on that arrive but nobody analyses. */
  private unread(now: number) {
    if (!isFresh(this.ai, now) || !isFresh(this.gateway, now)) return 0;
    return Math.max(this.gateway!.beat.streams - this.ai!.beat.reading, 0);
  }

  private judge<T>(
    last: { at: number; beat: T } | undefined,
    now: number,
    check: (beat: T) => CameraProblem[],
  ): CameraServiceHealth {
    const heardAt = last ? new Date(last.at) : null;
    // A server without cameras has nobody to hear from.
    if (!last && !this.config.get<string>('cameras.serviceToken')) {
      return { state: 'no_data', heardAt, problems: [] };
    }
    if (!last || !isFresh(last, now)) {
      return now - (last?.at ?? this.startedAt) > SILENT_MS
        ? {
            state: 'trouble',
            heardAt,
            problems: [{ code: 'silent', count: null }],
          }
        : { state: 'no_data', heardAt, problems: [] };
    }
    const problems = check(last.beat).filter((problem) => problem.count);
    return { state: problems.length ? 'trouble' : 'ok', heardAt, problems };
  }
}

function isFresh(last: { at: number } | undefined, now: number) {
  return last !== undefined && now - last.at <= SILENT_MS;
}
