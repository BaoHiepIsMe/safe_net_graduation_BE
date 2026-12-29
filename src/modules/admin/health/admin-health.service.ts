import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FirebaseService } from '../../../infrastructure/firebase/firebase.service';
import { RealtimeGateway } from '../../../infrastructure/realtime/realtime.gateway';
import { CameraServicesHealthService } from '../../cameras/camera-services-health.service';
import { AdminDb } from '../core/admin-db.service';
import type { AdminActor } from '../core/admin-route.decorator';

/**
 * `ok` and `trouble` always come from a measurement. Without one it is
 * `no_data`, which is not the same as working.
 */
export type HealthState = 'ok' | 'trouble' | 'no_data';

/** The areas the API counts its requests by; see RequestCounterMiddleware. */
const AREAS = [
  'api',
  'auth',
  'sos',
  'falls',
  'cameras',
  'notifications',
] as const;

const PROBE_TIMEOUT_MS = 3_000;
/** However often the page is opened, a service is asked this rarely. */
const PROBE_KEPT_MS = 30_000;

export interface Probe {
  state: HealthState;
  latencyMs: number | null;
  checkedAt: Date | null;
}

interface Counted {
  requests: number;
  failed: number;
  durationMs: number;
  slowestMs: number;
}

/** Works from totals only: no log line, address or person is behind them. */
@Injectable()
export class AdminHealthService {
  private readonly kept = new Map<string, { until: number; probe: Probe }>();

  constructor(
    private readonly db: AdminDb,
    private readonly config: ConfigService,
    private readonly firebase: FirebaseService,
    private readonly realtime: RealtimeGateway,
    private readonly cameraServices: CameraServicesHealthService,
  ) {}

  async read(actor: AdminActor) {
    const supabase = this.config.get<string>('supabase.url');
    const media = this.config.get<string>('cameras.mediaBaseUrl');
    const [auth, cameras] = await Promise.all([
      this.probe('auth', supabase && `${supabase}/auth/v1/health`, {
        apikey: this.config.get<string>('supabase.anonKey') ?? '',
      }),
      this.probe('cameras', media),
    ]);
    return this.db.run(actor, { action: 'health.read' }, async (tx) => {
      const askedAt = performance.now();
      await tx.$queryRaw`SELECT 1`;
      const database: Probe = {
        state: 'ok',
        latencyMs: Math.round(performance.now() - askedAt),
        checkedAt: new Date(),
      };
      const areas = await tx.$queryRaw<
        (Counted & { area: string; period: 'hour' | 'day' })[]
      >`
        SELECT substr(metric, 6) AS area, period,
          sum(requests)::int AS requests, sum(failures)::int AS failed,
          sum(duration_ms)::float8 AS "durationMs", max(slowest_ms)::int AS "slowestMs"
        FROM admin.service_counters
        CROSS JOIN (VALUES ('hour', interval '1 hour'), ('day', interval '24 hours')) AS p (period, span)
        WHERE metric LIKE 'area.%' AND slot > now() - span
        GROUP BY metric, period`;
      const hours = await tx.$queryRaw<
        { start: Date; requests: number; failed: number }[]
      >`
        SELECT h AS start, coalesce(sum(c.requests), 0)::int AS requests,
          coalesce(sum(c.failures), 0)::int AS failed
        FROM generate_series(date_trunc('hour', now()) - interval '23 hours',
          date_trunc('hour', now()), interval '1 hour') AS h
        LEFT JOIN admin.service_counters c
          ON c.metric LIKE 'area.%' AND c.slot >= h AND c.slot < h + interval '1 hour'
        GROUP BY h ORDER BY h`;
      const [{ since }] = await tx.$queryRaw<{ since: Date | null }[]>`
        SELECT min(slot) AS since FROM admin.service_counters
        WHERE metric LIKE 'area.%'`;
      const [{ push }] = await tx.$queryRaw<
        { push: { accepted: number; failed: number; lastAt: string | null } }[]
      >`SELECT admin.push_health() AS push`;
      const counted = (area: string, period: string) =>
        areas.find((row) => row.area === area && row.period === period);
      const cameraServices = this.cameraServices.read();
      return {
        checkedAt: new Date(),
        measuredSince: since,
        process: { uptimeSeconds: Math.floor(process.uptime()) },
        services: {
          database,
          auth,
          cameras,
          cameraGateway: cameraServices.gateway,
          cameraAi: cameraServices.ai,
          push: { ...pushState(this.firebase.available, push), ...push },
          realtime: { state: this.realtimeState() },
        },
        areas: AREAS.map((area) => ({
          area,
          state: stateOf(counted(area, 'hour')),
          lastHour: figures(counted(area, 'hour')),
          last24h: figures(counted(area, 'day')),
        })),
        hours: hours.map((hour) => ({
          ...hour,
          // An hour before counting began is unknown, not quiet.
          measured:
            since !== null &&
            hour.start.getTime() + 3_600_000 > since.getTime(),
        })),
      };
    });
  }

  /** Only a phone connected right now proves it; how many is not told. */
  private realtimeState(): HealthState {
    const open = (this.realtime.server?.engine as { clientsCount?: number })
      ?.clientsCount;
    return open ? 'ok' : 'no_data';
  }

  /** Any answer below 500 means the service is there. The body is not read. */
  private async probe(
    name: string,
    url: string | undefined,
    headers: Record<string, string> = {},
  ): Promise<Probe> {
    if (!url) return { state: 'no_data', latencyMs: null, checkedAt: null };
    const now = Date.now();
    const known = this.kept.get(name);
    if (known && known.until > now) return known.probe;
    const askedAt = performance.now();
    let state: HealthState = 'trouble';
    try {
      const reply = await fetch(url, {
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      await reply.body?.cancel();
      if (reply.status < 500) state = 'ok';
    } catch {
      // No answer in time is the measurement.
    }
    const probe = {
      state,
      latencyMs:
        state === 'ok' ? Math.round(performance.now() - askedAt) : null,
      checkedAt: new Date(),
    };
    this.kept.set(name, { until: now + PROBE_KEPT_MS, probe });
    return probe;
  }
}

/** One failure among few requests is not yet a trend. */
export function stateOf(counted?: { requests: number; failed: number }) {
  if (!counted?.requests) return 'no_data' satisfies HealthState;
  const { requests, failed } = counted;
  return failed >= 3 && failed / requests >= 0.05 ? 'trouble' : 'ok';
}

export function pushState(
  available: boolean,
  push: { accepted: number; failed: number },
) {
  return {
    configured: available,
    state: available
      ? stateOf({
          requests: push.accepted + push.failed,
          failed: push.failed,
        })
      : ('no_data' satisfies HealthState),
  };
}

function figures(counted?: Counted) {
  if (!counted?.requests) return null;
  return {
    requests: counted.requests,
    failed: counted.failed,
    averageMs: Math.round(counted.durationMs / counted.requests),
    slowestMs: counted.slowestMs,
  };
}
