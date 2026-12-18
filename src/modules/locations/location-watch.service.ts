import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { FirebaseService } from '../../infrastructure/firebase/firebase.service';
import { LocationsRepository } from './locations.repository';

export const LOCATION_WATCH_START_EVENT = 'location.watch.start';
export const LOCATION_WATCH_STOP_EVENT = 'location.watch.stop';
export const LOCATION_WATCH_EVENT = 'location.watch';
export const LOCATION_WATCH_LEASE_MS = 65_000;
export const LOCATION_WATCH_PUSH_COOLDOWN_MS = 45_000;
const LOCATION_WATCH_SWEEP_MS = 30_000;

export const locationWatchPayloadSchema = z
  .object({
    familyId: z.string().uuid(),
  })
  .strict();

interface WatchLease {
  targetUserIds: Set<string>;
  expiresAt: number;
}

export interface WatchGatewayCallbacks {
  emitToUser: (userId: string, event: string, data: unknown) => void;
  isUserOnline: (userId: string) => boolean;
}

@Injectable()
export class LocationWatchService implements OnModuleDestroy {
  private readonly logger = new Logger(LocationWatchService.name);
  private readonly socketLeases = new Map<string, Map<string, WatchLease>>();
  private readonly targetWatchers = new Map<string, Set<string>>();
  private readonly lastPushAt = new Map<string, number>();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private latestCallbacks: WatchGatewayCallbacks | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly locationsRepository: LocationsRepository,
    private readonly firebase: FirebaseService,
  ) {}

  onModuleDestroy() {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  async startWatch(
    socketId: string,
    viewerUserId: string,
    familyId: string,
    callbacks: WatchGatewayCallbacks,
    now = Date.now(),
  ): Promise<{ allowed: boolean; targetCount: number; expiresAt?: string }> {
    this.latestCallbacks = callbacks;
    this.ensureSweepTimer();

    const membership = await this.prisma.familyMember.findFirst({
      where: {
        familyId,
        userId: viewerUserId,
        status: 'accepted',
        family: { status: 'active' },
      },
      select: { id: true },
    });
    if (!membership) {
      return { allowed: false, targetCount: 0 };
    }

    const rows = await this.locationsRepository.findFamilyCurrentLocations(
      familyId,
      viewerUserId,
    );
    const targetUserIds = new Set(
      rows.map((row) => row.user_id).filter((id) => id !== viewerUserId),
    );

    let perSocket = this.socketLeases.get(socketId);
    if (!perSocket) {
      perSocket = new Map();
      this.socketLeases.set(socketId, perSocket);
    }
    const previousLease = perSocket.get(familyId);
    const expiresAtMs = now + LOCATION_WATCH_LEASE_MS;
    const expiresAtIso = new Date(expiresAtMs).toISOString();
    perSocket.set(familyId, { targetUserIds, expiresAt: expiresAtMs });

    if (previousLease) {
      for (const oldTarget of previousLease.targetUserIds) {
        if (!targetUserIds.has(oldTarget)) {
          this.removeWatcherIfUnused(socketId, oldTarget, callbacks.emitToUser);
        }
      }
    }

    for (const targetUserId of targetUserIds) {
      let watchers = this.targetWatchers.get(targetUserId);
      if (!watchers) {
        watchers = new Set();
        this.targetWatchers.set(targetUserId, watchers);
      }
      watchers.add(socketId);

      callbacks.emitToUser(targetUserId, LOCATION_WATCH_EVENT, {
        active: true,
        expiresAt: expiresAtIso,
      });

      if (!callbacks.isUserOnline(targetUserId)) {
        await this.sendSilentWakeupPush(targetUserId, expiresAtIso, now);
      }
    }

    return {
      allowed: true,
      targetCount: targetUserIds.size,
      expiresAt: expiresAtIso,
    };
  }

  stopWatch(
    socketId: string,
    familyId: string,
    emitToUser: (userId: string, event: string, data: unknown) => void,
  ): void {
    const perSocket = this.socketLeases.get(socketId);
    if (!perSocket) return;
    const lease = perSocket.get(familyId);
    if (!lease) return;
    perSocket.delete(familyId);
    if (perSocket.size === 0) {
      this.socketLeases.delete(socketId);
    }
    for (const targetUserId of lease.targetUserIds) {
      this.removeWatcherIfUnused(socketId, targetUserId, emitToUser);
    }
  }

  handleDisconnect(
    socketId: string,
    emitToUser: (userId: string, event: string, data: unknown) => void,
  ): void {
    const perSocket = this.socketLeases.get(socketId);
    if (!perSocket) return;
    const allTargets = new Set<string>();
    for (const lease of perSocket.values()) {
      for (const target of lease.targetUserIds) {
        allTargets.add(target);
      }
    }
    this.socketLeases.delete(socketId);
    for (const targetUserId of allTargets) {
      this.removeWatcherIfUnused(socketId, targetUserId, emitToUser);
    }
  }

  expireStaleLeases(
    emitToUser: (userId: string, event: string, data: unknown) => void,
    now = Date.now(),
  ): void {
    for (const [socketId, perSocket] of this.socketLeases.entries()) {
      for (const [familyId, lease] of perSocket.entries()) {
        if (lease.expiresAt <= now) {
          this.stopWatch(socketId, familyId, emitToUser);
        }
      }
    }
  }

  private removeWatcherIfUnused(
    socketId: string,
    targetUserId: string,
    emitToUser: (userId: string, event: string, data: unknown) => void,
  ): void {
    const perSocket = this.socketLeases.get(socketId);
    if (perSocket) {
      for (const lease of perSocket.values()) {
        if (lease.targetUserIds.has(targetUserId)) return;
      }
    }
    const watchers = this.targetWatchers.get(targetUserId);
    if (!watchers) return;
    watchers.delete(socketId);
    if (watchers.size === 0) {
      this.targetWatchers.delete(targetUserId);
      emitToUser(targetUserId, LOCATION_WATCH_EVENT, { active: false });
    }
  }

  private async sendSilentWakeupPush(
    targetUserId: string,
    expiresAt: string,
    now: number,
  ): Promise<void> {
    try {
      const device = await this.prisma.device.findFirst({
        where: {
          userId: targetUserId,
          isActive: true,
          isPrimaryTracking: true,
          platform: 'android',
          fcmToken: { not: null },
        },
        select: { id: true, fcmToken: true },
      });
      if (!device?.fcmToken) return;
      const last = this.lastPushAt.get(device.id);
      if (last !== undefined && now - last < LOCATION_WATCH_PUSH_COOLDOWN_MS) {
        return;
      }
      this.lastPushAt.set(device.id, now);
      await this.firebase.sendDataMessage({
        token: device.fcmToken,
        data: { type: 'location_watch', expiresAt },
        androidPriority: 'high',
        ttlMs: 60_000,
      });
    } catch {
      this.logger.warn('Silent live-watch wakeup push failed');
    }
  }

  private ensureSweepTimer(): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => {
      if (this.latestCallbacks) {
        this.expireStaleLeases(this.latestCallbacks.emitToUser);
      }
    }, LOCATION_WATCH_SWEEP_MS);
    this.sweepTimer.unref?.();
  }
}
