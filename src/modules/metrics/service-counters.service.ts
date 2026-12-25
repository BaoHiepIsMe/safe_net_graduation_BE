import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { Prisma } from '../../generated/prisma/client';

const FLUSH_MS = 60_000;
const SLOT_MS = 5 * 60_000;

interface Counter {
  metric: string;
  slot: number;
  requests: number;
  failures: number;
  durationMs: number;
  slowestMs: number;
}

/**
 * Kept in memory and added to the database once a minute, so counting costs a
 * request nothing and can never fail one. A crash loses at most that minute.
 */
@Injectable()
export class ServiceCountersService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(ServiceCountersService.name);
  private counters = new Map<string, Counter>();
  private timer?: NodeJS.Timeout;

  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.flush(), FLUSH_MS);
    this.timer.unref();
  }

  async onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }

  add(
    metric: string,
    { failed = false, durationMs = 0 } = {},
    now = Date.now(),
  ) {
    const slot = now - (now % SLOT_MS);
    const key = `${metric}|${slot}`;
    let counter = this.counters.get(key);
    if (!counter) {
      counter = {
        metric,
        slot,
        requests: 0,
        failures: 0,
        durationMs: 0,
        slowestMs: 0,
      };
      this.counters.set(key, counter);
    }
    counter.requests += 1;
    if (failed) counter.failures += 1;
    counter.durationMs += durationMs;
    counter.slowestMs = Math.max(counter.slowestMs, durationMs);
  }

  async flush() {
    const due = [...this.counters.values()];
    if (!due.length) return;
    this.counters = new Map();
    try {
      await this.prisma.$executeRaw`
        INSERT INTO admin.service_counters
          (metric, slot, requests, failures, duration_ms, slowest_ms)
        VALUES ${Prisma.join(
          due.map(
            (row) =>
              Prisma.sql`(${row.metric}, ${new Date(row.slot)}, ${row.requests},
                ${row.failures}, ${Math.round(row.durationMs)}, ${Math.round(row.slowestMs)})`,
          ),
        )}
        ON CONFLICT (metric, slot) DO UPDATE SET
          requests = service_counters.requests + excluded.requests,
          failures = service_counters.failures + excluded.failures,
          duration_ms = service_counters.duration_ms + excluded.duration_ms,
          slowest_ms = greatest(service_counters.slowest_ms, excluded.slowest_ms)`;
    } catch {
      this.logger.warn('Request counters of the last minute were lost');
    }
  }
}
