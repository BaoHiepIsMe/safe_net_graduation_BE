import { serializableWrite } from '../../infrastructure/database/serializable-write';
import {
  requestFingerprint,
  verifyFingerprint,
} from '../../common/utils/request-fingerprint';
import { Injectable } from '@nestjs/common';
import {
  inAlertWindow,
  scheduleData,
  scheduleSelect,
} from './geofence-schedule';
import { Prisma } from '../../generated/prisma/client';
import {
  visibleLocationWhere,
  findCareManagerUserIds,
} from '../families/care-scope.util';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import {
  transitionRadius,
  isPointInsideCircularGeofence,
} from './geofence-distance';
import { decideGeofenceTransition } from './geofence-transition';
import {
  CreateGeofenceDto,
  GeofenceEventCursor,
  GeofenceEventQueryDto,
  GeofenceListQueryDto,
  ReplaceGeofenceMembersDto,
  UpdateGeofenceDto,
} from './dto/geofence.dto';
import { GEOFENCE_TRANSACTION_RETRY_LIMIT } from './geofences.constants';

const assignmentSelect = {
  member_id: true,
  notify_on_enter: true,
  notify_on_exit: true,
  FamilyMember: {
    select: {
      userId: true,
      displayName: true,
      canManageCare: true,
      isCareRecipient: true,
      isHired: true,
      profile: {
        select: { fullName: true, avatarUrl: true, dateOfBirth: true },
      },
    },
  },
} as const;

const geofenceSelect = {
  ...scheduleSelect,
  id: true,
  family_id: true,
  name: true,
  address: true,
  center_latitude: true,
  center_longitude: true,
  radius_meters: true,
  icon: true,
  is_active: true,
  created_at: true,
  updated_at: true,
  GeofenceMember: { select: assignmentSelect, orderBy: { id: 'asc' } },
} as const;

export interface CommittedLocationForGeofences {
  id: string;
  userId: string;
  accuracy?: number | null;
  latitude: number;
  longitude: number;
  recordedAt: Date;
}

@Injectable()
export class GeofencesRepository {
  constructor(private readonly prisma: PrismaService) {}

  createWithMembers(
    familyId: string,
    actorUserId: string,
    dto: CreateGeofenceDto,
  ) {
    const fingerprint = requestFingerprint({
      familyId,
      ...dto,
      members: [...dto.members].sort((a, b) =>
        a.memberId.localeCompare(b.memberId),
      ),
    });
    return serializableWrite(
      this.prisma,
      async (tx) => {
        if (dto.clientRequestId) {
          await tx.$queryRaw(
            Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`zone-create:${actorUserId}:${dto.clientRequestId}`}, 0))`,
          );
          const existing = await tx.geofence.findUnique({
            where: {
              created_by_clientRequestId: {
                created_by: actorUserId,
                clientRequestId: dto.clientRequestId,
              },
            },
            select: { ...geofenceSelect, requestFingerprint: true },
          });
          if (existing) {
            verifyFingerprint(existing.requestFingerprint, fingerprint);
            return { outcome: 'created' as const, geofence: existing };
          }
        }
        const invalidMemberIds = await this.findInvalidMemberIds(
          tx,
          familyId,
          dto.members.map((item) => item.memberId),
        );
        if (invalidMemberIds.length > 0) {
          return { outcome: 'invalid_members' as const, invalidMemberIds };
        }
        const geofence = await tx.geofence.create({
          data: {
            family_id: familyId,
            created_by: actorUserId,
            clientRequestId: dto.clientRequestId,
            requestFingerprint: dto.clientRequestId ? fingerprint : null,
            name: dto.name,
            address: dto.address,
            center_latitude: dto.centerLatitude,
            center_longitude: dto.centerLongitude,
            radius_meters: dto.radiusMeters,
            icon: dto.icon,
            ...scheduleData(dto.alertSchedule),
            alerts_enabled: dto.alertsEnabled,
            GeofenceMember: {
              create: dto.members.map((item) => ({
                family_id: familyId,
                member_id: item.memberId,
                notify_on_enter: item.notifyOnEnter,
                notify_on_exit: item.notifyOnExit,
              })),
            },
          },
          select: geofenceSelect,
        });
        return { outcome: 'created' as const, geofence };
      },
      true,
    );
  }

  /**
   * [scopeMemberIds] limits the page to geofences assigned to at least one of
   * those members (hired caregivers); `null` means no limit.
   */
  async list(
    familyId: string,
    query: GeofenceListQueryDto,
    scopeMemberIds: string[] | null = null,
  ) {
    const where = {
      family_id: familyId,
      ...(query.active === undefined ? {} : { is_active: query.active }),
      ...(scopeMemberIds
        ? { GeofenceMember: { some: { member_id: { in: scopeMemberIds } } } }
        : {}),
    } satisfies Prisma.GeofenceWhereInput;
    const [rows, total] = await Promise.all([
      this.prisma.geofence.findMany({
        where,
        select: geofenceSelect,
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.geofence.count({ where }),
    ]);
    return { rows, total };
  }

  findOne(familyId: string, geofenceId: string) {
    return this.prisma.geofence.findFirst({
      where: { id: geofenceId, family_id: familyId },
      select: geofenceSelect,
    });
  }

  update(familyId: string, geofenceId: string, dto: UpdateGeofenceDto) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.geofence.findFirst({
        where: { id: geofenceId, family_id: familyId },
        select: {
          id: true,
          center_latitude: true,
          center_longitude: true,
          radius_meters: true,
          is_active: true,
        },
      });
      if (!existing) return null;
      if (
        (dto.centerLatitude !== undefined &&
          dto.centerLatitude !== Number(existing.center_latitude)) ||
        (dto.centerLongitude !== undefined &&
          dto.centerLongitude !== Number(existing.center_longitude)) ||
        (dto.radiusMeters !== undefined &&
          dto.radiusMeters !== Number(existing.radius_meters)) ||
        (dto.isActive !== undefined && dto.isActive !== existing.is_active)
      ) {
        await tx.geofenceState.deleteMany({
          where: { geofence_id: geofenceId },
        });
      }
      return tx.geofence.update({
        where: { id: geofenceId },
        data: {
          name: dto.name,
          address: dto.address,
          center_latitude: dto.centerLatitude,
          center_longitude: dto.centerLongitude,
          radius_meters: dto.radiusMeters,
          icon: dto.icon,
          ...scheduleData(dto.alertSchedule),
          alerts_enabled: dto.alertsEnabled,
          is_active: dto.isActive,
          updated_at: new Date(),
        },
        select: geofenceSelect,
      });
    });
  }

  deactivate(familyId: string, geofenceId: string) {
    return this.prisma.geofence.updateMany({
      where: { id: geofenceId, family_id: familyId },
      data: { is_active: false, updated_at: new Date() },
    });
  }

  replaceMembers(
    familyId: string,
    geofenceId: string,
    dto: ReplaceGeofenceMembersDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${'zone-members:' + geofenceId}, 0))`,
      );
      const geofence = await tx.geofence.findFirst({
        where: { id: geofenceId, family_id: familyId },
        select: { id: true },
      });
      if (!geofence) return { outcome: 'not_found' as const };
      const invalidMemberIds = await this.findInvalidMemberIds(
        tx,
        familyId,
        dto.members.map((item) => item.memberId),
      );
      if (invalidMemberIds.length > 0) {
        return { outcome: 'invalid_members' as const, invalidMemberIds };
      }
      const previous = await tx.geofenceMember.findMany({
        where: { geofence_id: geofenceId },
        select: {
          member_id: true,
          notify_on_enter: true,
          notify_on_exit: true,
        },
      });
      const byId = new Map(previous.map((row) => [row.member_id, row]));
      const keep = new Set(dto.members.map((item) => item.memberId));
      const removed = previous
        .filter((row) => !keep.has(row.member_id))
        .map((row) => row.member_id);
      if (removed.length) {
        const where = { geofence_id: geofenceId, member_id: { in: removed } };
        await tx.geofenceState.deleteMany({ where });
        await tx.geofenceMember.deleteMany({ where });
      }
      for (const item of dto.members) {
        const old = byId.get(item.memberId);
        if (
          old &&
          (old.notify_on_enter !== item.notifyOnEnter ||
            old.notify_on_exit !== item.notifyOnExit)
        ) {
          await tx.geofenceMember.updateMany({
            where: { geofence_id: geofenceId, member_id: item.memberId },
            data: {
              notify_on_enter: item.notifyOnEnter,
              notify_on_exit: item.notifyOnExit,
            },
          });
        }
      }
      const added = dto.members.filter((item) => !byId.has(item.memberId));
      if (added.length > 0) {
        await tx.geofenceMember.createMany({
          data: added.map((item) => ({
            family_id: familyId,
            geofence_id: geofenceId,
            member_id: item.memberId,
            notify_on_enter: item.notifyOnEnter,
            notify_on_exit: item.notifyOnExit,
          })),
        });
      }
      const updated = await tx.geofence.findUniqueOrThrow({
        where: { id: geofenceId },
        select: geofenceSelect,
      });
      return { outcome: 'updated' as const, geofence: updated };
    });
  }

  async listEvents(
    familyId: string,
    query: GeofenceEventQueryDto,
    cursor?: GeofenceEventCursor,
    scopeMemberIds: string[] | null = null,
    viewer?: string,
  ) {
    const cursorWhere = cursor
      ? {
          OR: [
            { detected_at: { lt: cursor.detectedAt } },
            { detected_at: cursor.detectedAt, id: { lt: cursor.id } },
          ],
        }
      : {};
    const where: Prisma.GeofenceEventWhereInput = {
      family_id: familyId,
      Family: { status: 'active' },
      FamilyMember: {
        status: 'accepted',
        ...(viewer ? visibleLocationWhere(viewer) : {}),
      },
      member_id: { in: scopeMemberIds ?? undefined, equals: query.memberId },
      ...(query.geofenceId ? { geofence_id: query.geofenceId } : {}),
      ...(query.eventType ? { event_type: query.eventType } : {}),
      ...(query.from ? { detected_at: { gte: query.from } } : {}),
    };
    const rows = this.prisma.geofenceEvent.findMany({
      where: { ...where, ...cursorWhere },
      select: {
        id: true,
        event_type: true,
        latitude: true,
        longitude: true,
        detected_at: true,
        created_at: true,
        Geofence: { select: { id: true, name: true } },
        FamilyMember: {
          select: {
            id: true,
            displayName: true,
            profile: { select: { fullName: true, avatarUrl: true } },
          },
        },
      },
      orderBy: [{ detected_at: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
    if (cursor) return { rows: await rows, totals: undefined };
    const [events, entered, exited] = await this.prisma.$transaction(
      [
        rows,
        this.prisma.geofenceEvent.count({
          where: { AND: [where, { event_type: 'enter' }] },
        }),
        this.prisma.geofenceEvent.count({
          where: { AND: [where, { event_type: 'exit' }] },
        }),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    return { rows: events, totals: { entered, exited } };
  }

  private assignments(tx: Prisma.TransactionClient, userId: string) {
    return tx.geofenceMember.findMany({
      where: {
        FamilyMember: {
          userId,
          status: 'accepted',
          family: { status: 'active' },
        },
        Geofence: { is_active: true, Family: { status: 'active' } },
      },
      select: {
        family_id: true,
        member_id: true,
        notify_on_enter: true,
        notify_on_exit: true,
        Geofence: {
          select: {
            id: true,
            name: true,
            ...scheduleSelect,
            center_latitude: true,
            center_longitude: true,
            radius_meters: true,
          },
        },
      },
      orderBy: [{ geofence_id: 'asc' }, { member_id: 'asc' }],
    });
  }

  async evaluateBatch(
    locations: CommittedLocationForGeofences[],
    tx: Prisma.TransactionClient,
  ) {
    if (!locations.length) return [];
    const assignments = await this.assignments(tx, locations[0].userId);
    const events = [];
    for (const point of locations) {
      events.push(
        ...(await this.evaluateCommittedLocation(point, tx, assignments)),
      );
    }
    return events;
  }

  evaluateCommittedLocation(
    location: CommittedLocationForGeofences,
    transaction?: Prisma.TransactionClient,
    batchAssignments?: Awaited<ReturnType<GeofencesRepository['assignments']>>,
  ) {
    const work = async (tx: Prisma.TransactionClient) => {
      const assignments =
        batchAssignments ?? (await this.assignments(tx, location.userId));

      const transitions: Array<{
        id: string;
        familyId: string;
        geofenceId: string;
        geofenceName: string;
        memberId: string;
        eventType: 'enter' | 'exit';
        latitude: number;
        longitude: number;
        occurredAt: Date;
        recipientUserIds: string[];
      }> = [];

      for (const assignment of assignments) {
        const lockKey = `${assignment.Geofence.id}:${assignment.member_id}`;
        await tx.$executeRaw(
          Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`,
        );
        const state = await tx.geofenceState.findUnique({
          where: {
            geofence_id_member_id: {
              geofence_id: assignment.Geofence.id,
              member_id: assignment.member_id,
            },
          },
        });
        const isInside = isPointInsideCircularGeofence(
          location.latitude,
          location.longitude,
          Number(assignment.Geofence.center_latitude),
          Number(assignment.Geofence.center_longitude),
          transitionRadius(
            assignment.Geofence.radius_meters,
            location.accuracy,
            state?.is_inside,
          ),
        );
        const decision = decideGeofenceTransition(
          state
            ? {
                isInside: state.is_inside,
                lastLocationId: state.last_location_id,
                lastRecordedAt: state.last_recorded_at,
              }
            : null,
          isInside,
          location.id,
          location.recordedAt,
        );
        if (decision === 'stale') continue;

        if (!state) {
          await tx.geofenceState.create({
            data: {
              family_id: assignment.family_id,
              geofence_id: assignment.Geofence.id,
              member_id: assignment.member_id,
              is_inside: isInside,
              last_location_id: location.id,
              last_recorded_at: location.recordedAt,
            },
          });
          continue;
        }

        await tx.geofenceState.update({
          where: { id: state.id },
          data: {
            is_inside: isInside,
            last_location_id: location.id,
            last_recorded_at: location.recordedAt,
            updated_at: new Date(),
          },
        });
        if (decision === 'inside' || decision === 'outside') continue;

        const eventType =
          decision === 'enter' ? ('enter' as const) : ('exit' as const);
        const deliveryEnabled =
          inAlertWindow(assignment.Geofence, location.recordedAt) &&
          (isInside ? assignment.notify_on_enter : assignment.notify_on_exit);
        const event = await tx.geofenceEvent.create({
          data: {
            notificationDueAt: deliveryEnabled ? new Date() : null,
            family_id: assignment.family_id,
            geofence_id: assignment.Geofence.id,
            member_id: assignment.member_id,
            location_id: location.id,
            event_type: eventType,
            latitude: location.latitude,
            longitude: location.longitude,
            detected_at: location.recordedAt,
          },
          select: { id: true, detected_at: true },
        });

        const recipientUserIds = deliveryEnabled
          ? await findCareManagerUserIds(
              tx,
              assignment.family_id,
              {
                memberId: assignment.member_id,
                userId: location.userId,
              },
              { alertsOnly: true, location: true },
            )
          : [];
        transitions.push({
          id: event.id,
          familyId: assignment.family_id,
          geofenceId: assignment.Geofence.id,
          geofenceName: assignment.Geofence.name,
          memberId: assignment.member_id,
          eventType,
          latitude: location.latitude,
          longitude: location.longitude,
          occurredAt: event.detected_at,
          recipientUserIds,
        });
      }
      return transitions;
    };
    return transaction
      ? work(transaction)
      : this.withTransactionRetry(() =>
          this.prisma.$transaction(work, {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          }),
        );
  }

  claimNotificationJobs() {
    return this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      UPDATE public.geofence_events SET notification_attempts = notification_attempts + 1,
        notification_due_at = now() + interval '2 minutes' * (1 << LEAST(notification_attempts, 5))
      WHERE id IN (SELECT id FROM public.geofence_events WHERE notification_due_at <= now() AND notification_attempts < 8
        ORDER BY notification_due_at, id LIMIT 50 FOR UPDATE SKIP LOCKED)
      RETURNING id
    `);
  }

  completeNotificationJob(id: string) {
    return this.prisma.geofenceEvent.updateMany({
      where: { id, notificationDueAt: { not: null } },
      data: { notificationDueAt: null },
    });
  }

  private async findInvalidMemberIds(
    tx: Prisma.TransactionClient,
    familyId: string,
    memberIds: string[],
  ) {
    if (memberIds.length === 0) return [];
    const valid = await tx.familyMember.findMany({
      where: { id: { in: memberIds }, familyId, status: 'accepted' },
      select: { id: true },
    });
    const validIds = new Set(valid.map((item) => item.id));
    return memberIds.filter((id) => !validIds.has(id));
  }

  private async withTransactionRetry<T>(work: () => Promise<T>): Promise<T> {
    for (
      let attempt = 1;
      attempt <= GEOFENCE_TRANSACTION_RETRY_LIMIT;
      attempt++
    ) {
      try {
        return await work();
      } catch (error) {
        const retryable =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2034';
        if (!retryable || attempt === GEOFENCE_TRANSACTION_RETRY_LIMIT)
          throw error;
      }
    }
    throw new Error('Unreachable geofence transaction retry state');
  }
}
