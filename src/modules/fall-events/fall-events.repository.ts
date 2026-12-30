import {
  requestFingerprint,
  verifyFingerprint,
} from '../../common/utils/request-fingerprint';
import { serializableWrite } from '../../infrastructure/database/serializable-write';
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import {
  CameraFallDto,
  FallCursor,
  FallListQueryDto,
  FallRange,
  ReportFallDto,
} from './dto/fall-event.dto';
import {
  FALL_OPEN_STATUSES,
  FALL_OUTCOME_STATUS,
  FALL_REVIEW_STATUSES,
  FallReviewStatus,
} from './fall-events.constants';

export const safeFallEventSelect = {
  id: true,
  family_id: true,
  member_id: true,
  source_type: true,
  device_id: true,
  camera_id: true,
  camera_alerts_muted: true,
  confidence_score: true,
  status: true,
  latitude: true,
  longitude: true,
  detected_at: true,
  resolved_at: true,
  note: true,
  sos_client_request_id: true,
  false_alarm_reported_at: true,
  /** Storage path of a camera snapshot; signed per request, never returned. */
  image_url: true,
  FamilyMember: {
    select: {
      id: true,
      userId: true,
      displayName: true,
      profile: { select: { fullName: true, avatarUrl: true } },
    },
  },
  Profile: { select: { id: true, fullName: true } },
  Camera: { select: { id: true, name: true, locationLabel: true } },
  Device: { select: { deviceName: true } },
} as const;

export type FallEventRow = Prisma.FallEventGetPayload<{
  select: typeof safeFallEventSelect;
}>;

@Injectable()
export class FallEventsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * One row per family the reporter belongs to. Re-sending the same
   * [ReportFallDto.clientRequestId] returns the rows already stored.
   */
  async report(userId: string, dto: ReportFallDto) {
    const fingerprint = requestFingerprint({
      ...dto,
      falseAlarm: undefined,
      detectedAt: new Date(dto.detectedAt),
    });
    return serializableWrite(
      this.prisma,
      async (tx) => {
        await tx.$queryRaw(
          Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`fall:${userId}:${dto.clientRequestId}`}, 0))`,
        );
        const memberships = await tx.familyMember.findMany({
          where: { userId, status: 'accepted', family: { status: 'active' } },
          select: { id: true, familyId: true },
          orderBy: { id: 'asc' },
        });
        // A device that is not the reporter's own is ignored, not trusted.
        const device = dto.deviceId
          ? await tx.device.findFirst({
              where: { id: dto.deviceId, userId, isActive: true },
              select: { id: true },
            })
          : null;
        const created: FallEventRow[] = [];
        const reused: FallEventRow[] = [];
        /** Reused rows that just got the false-alarm answer. */
        const marked: FallEventRow[] = [];
        const now = new Date();
        // A replay must never announce a previous fall to a newly joined family.
        const previous = await tx.fallEvent.findMany({
          where: {
            client_request_id: dto.clientRequestId,
            source_type: 'phone',
            FamilyMember: { userId },
          },
          select: { ...safeFallEventSelect, request_fingerprint: true },
        });
        const byMember = new Map(previous.map((row) => [row.member_id, row]));
        for (const row of previous)
          verifyFingerprint(row.request_fingerprint, fingerprint);
        for (const m of memberships) {
          const existing = byMember.get(m.id);
          if (previous.length && !existing) continue;
          if (existing) {
            const mark =
              dto.falseAlarm === true &&
              existing.false_alarm_reported_at === null &&
              existing.sos_client_request_id === null &&
              !(FALL_OPEN_STATUSES as readonly string[]).includes(
                existing.status ?? '',
              );
            if (!mark) {
              reused.push(existing);
              continue;
            }
            const updated = await tx.fallEvent.update({
              where: { id: existing.id },
              data: { false_alarm_reported_at: now, updated_at: now },
              select: safeFallEventSelect,
            });
            reused.push(updated);
            marked.push(updated);
            continue;
          }
          created.push(
            await tx.fallEvent.create({
              data: {
                family_id: m.familyId,
                member_id: m.id,
                source_type: 'phone',
                request_fingerprint: fingerprint,
                device_id: device?.id ?? null,
                confidence_score: dto.confidence ?? null,
                status: FALL_OUTCOME_STATUS[dto.outcome],
                latitude: dto.latitude ?? null,
                longitude: dto.longitude ?? null,
                detected_at: new Date(dto.detectedAt),
                client_request_id: dto.clientRequestId,
                sos_client_request_id: dto.sosClientRequestId ?? null,
                false_alarm_reported_at: dto.falseAlarm ? now : null,
              },
              select: safeFallEventSelect,
            }),
          );
        }
        return { created, reused, marked };
      },
      true,
    );
  }

  /**
   * The camera AI saw a fall. One row per camera and request id; the
   * member is set only when the camera watches exactly one person.
   */
  async reportFromCamera(cameraId: string, dto: CameraFallDto) {
    const fingerprint = requestFingerprint({
      ...dto,
      detectedAt: new Date(dto.detectedAt),
    });
    return serializableWrite(
      this.prisma,
      async (tx) => {
        await tx.$queryRaw(
          Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`fall:camera:${cameraId}:${dto.clientRequestId}`}, 0))`,
        );
        const camera = await tx.camera.findFirst({
          where: {
            id: cameraId,
            status: 'active',
            family: { status: 'active' },
          },
          select: {
            familyId: true,
            fallDetectionEnabled: true,
            familyAlertsEnabled: true,
            monitoredMembers: {
              where: { member: { status: 'accepted' } },
              select: { memberId: true },
            },
          },
        });
        if (!camera) return { outcome: 'not_found' as const };
        const existing = await tx.fallEvent.findUnique({
          where: {
            camera_id_client_request_id: {
              camera_id: cameraId,
              client_request_id: dto.clientRequestId,
            },
          },
          select: { ...safeFallEventSelect, request_fingerprint: true },
        });
        if (existing) {
          verifyFingerprint(existing.request_fingerprint, fingerprint);
          return { outcome: 'reused' as const, row: existing };
        }
        if (
          !camera.fallDetectionEnabled ||
          camera.monitoredMembers.length === 0
        ) {
          return { outcome: 'disabled' as const };
        }
        const row = await tx.fallEvent.create({
          data: {
            family_id: camera.familyId,
            // A camera sees that someone fell, never who: no member.
            member_id: null,
            source_type: 'camera',
            request_fingerprint: fingerprint,
            camera_id: cameraId,
            camera_alerts_muted: camera.familyAlertsEnabled === false,
            confidence_score: dto.confidence,
            // Open until a care manager checks it; nobody confirmed anything.
            status: 'detected',
            detected_at: new Date(dto.detectedAt),
            client_request_id: dto.clientRequestId,
            ai_result: {
              ...(dto.trackId !== undefined ? { trackId: dto.trackId } : {}),
              ...(dto.model ? { model: dto.model } : {}),
            },
          },
          select: safeFallEventSelect,
        });
        return { outcome: 'created' as const, row };
      },
      true,
    );
  }

  /** Accepted members each camera watches, keyed by camera id. */
  async monitoredMemberIds(cameraIds: string[]) {
    const unique = [...new Set(cameraIds)];
    const result = new Map<string, string[]>();
    if (unique.length === 0) return result;
    const rows = await this.prisma.cameraMonitoredMember.findMany({
      where: { cameraId: { in: unique }, member: { status: 'accepted' } },
      select: { cameraId: true, memberId: true },
    });
    for (const id of unique) result.set(id, []);
    for (const row of rows) result.get(row.cameraId)?.push(row.memberId);
    return result;
  }

  /** Accepted members of [familyId] with what care rules need. */
  familyMembers(familyId: string) {
    return this.prisma.familyMember.findMany({
      where: { familyId, status: 'accepted', family: { status: 'active' } },
      select: {
        id: true,
        userId: true,
        isCareRecipient: true,
        canManageCare: true,
        isHired: true,
        profile: { select: { dateOfBirth: true } },
      },
    });
  }

  /** Falls of [memberIds] and of the cameras that watch them. */
  list(
    familyId: string,
    memberIds: string[],
    query: FallListQueryDto,
    cursor?: FallCursor,
  ) {
    return this.prisma.fallEvent.findMany({
      where: {
        family_id: familyId,
        ...(query.open === 'true'
          ? { status: { in: [...FALL_OPEN_STATUSES] } }
          : {}),
        AND: [
          this.whoWhere(memberIds),
          this.rangeWhere(query),
          ...(cursor
            ? [
                {
                  OR: [
                    { detected_at: { lt: cursor.detectedAt } },
                    { detected_at: cursor.detectedAt, id: { lt: cursor.id } },
                  ],
                },
              ]
            : []),
        ],
      },
      select: safeFallEventSelect,
      orderBy: [{ detected_at: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
  }

  /** How many falls [list] would return over the period, per status. */
  async countByStatus(
    familyId: string,
    memberIds: string[],
    range: FallRange,
  ): Promise<Map<string, number>> {
    const groups = await this.prisma.fallEvent.groupBy({
      by: ['status'],
      where: {
        family_id: familyId,
        AND: [this.whoWhere(memberIds), this.rangeWhere(range)],
      },
      _count: { _all: true },
    });
    return new Map(
      groups.map((g) => [g.status ?? 'detected', g._count._all] as const),
    );
  }

  /**
   * Falls of [memberIds], and camera falls from cameras that watch one of
   * them: a camera sees that someone fell, not who.
   */
  private whoWhere(memberIds: string[]): Prisma.FallEventWhereInput {
    return {
      OR: [
        { member_id: { in: memberIds } },
        {
          source_type: 'camera',
          Camera: {
            monitoredMembers: { some: { memberId: { in: memberIds } } },
          },
        },
      ],
    };
  }

  /** Detected from [since] (inclusive) up to [until] (exclusive). */
  private rangeWhere(range: FallRange): Prisma.FallEventWhereInput {
    if (range.since === undefined && range.until === undefined) return {};
    return {
      detected_at: {
        ...(range.since !== undefined ? { gte: new Date(range.since) } : {}),
        ...(range.until !== undefined ? { lt: new Date(range.until) } : {}),
      },
    };
  }

  findInFamily(familyId: string, fallEventId: string) {
    return this.prisma.fallEvent.findFirst({
      where: { id: fallEventId, family_id: familyId },
      select: safeFallEventSelect,
    });
  }

  /** A fall this camera reported, in an active family. */
  findCameraFall(cameraId: string, fallEventId: string) {
    return this.prisma.fallEvent.findFirst({
      where: {
        id: fallEventId,
        camera_id: cameraId,
        source_type: 'camera',
        Family: { status: 'active' },
      },
      select: safeFallEventSelect,
    });
  }

  /** Stores the Storage object path of the fall's snapshot. */
  setSnapshotPath(fallEventId: string, path: string, now: Date) {
    return this.prisma.fallEvent.update({
      where: { id: fallEventId },
      data: { image_url: path, updated_at: now },
      select: safeFallEventSelect,
    });
  }

  /** Marks the fall handled or a false alarm, once. */
  async review(
    fallEventId: string,
    actorUserId: string,
    dto: { status: FallReviewStatus; note?: string | null },
    now: Date,
  ) {
    const updated = await this.prisma.fallEvent.updateMany({
      where: {
        id: fallEventId,
        status: { notIn: [...FALL_REVIEW_STATUSES] },
      },
      data: {
        status: dto.status,
        resolved_by: actorUserId,
        resolved_at: now,
        ...(dto.note !== undefined ? { note: dto.note } : {}),
        updated_at: now,
      },
    });
    return updated.count === 1;
  }

  /** SOS ids for the request ids phones linked, keyed by request id. */
  async sosEventIds(pairs: Array<{ userId: string; clientRequestId: string }>) {
    if (pairs.length === 0) return new Map<string, string>();
    const rows = await this.prisma.sosEvent.findMany({
      where: {
        OR: pairs.map((p) => ({
          actorUserId: p.userId,
          clientRequestId: p.clientRequestId,
        })),
      },
      select: { id: true, actorUserId: true, clientRequestId: true },
    });
    // Request ids are unique per actor, not across all members in a family.
    return new Map(
      rows.map((r) => [`${r.actorUserId}:${r.clientRequestId}`, r.id]),
    );
  }

  // A notification for one manager does not cover other managers. Reuse
  // createFromFallEvent's current care scope and per-recipient uniqueness.
  async listOpenIdsForRepair(
    from: Date,
    to: Date,
    limit: number,
    after?: string,
  ) {
    const rows = await this.prisma.fallEvent.findMany({
      where: {
        // `sos_sent` too: it may have happened during an earlier SOS.
        status: { in: [...FALL_OPEN_STATUSES] },
        camera_alerts_muted: false,
        updated_at: { gte: from, lt: to },
        Family: { status: 'active' },
        ...(after ? { id: { gt: after } } : {}),
      },
      orderBy: { id: 'asc' },
      take: limit,
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }
}
