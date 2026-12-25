import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client';
import { ErrorCode } from '../../common/constants/error-codes';
import {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../common/errors/app.error';
import {
  ageGroupOf,
  isEffectiveCareRecipient,
  isMinor,
} from '../../common/utils/age.util';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import { FamilyAccessService } from '../families/family-access.service';
import { GeofenceEvaluationService } from '../geofences/geofence-evaluation.service';
import {
  IngestBatchLocationDto,
  IngestLocationDto,
  LocationHistoryCursor,
  LocationHistoryQueryDto,
  LocationHistoryRange,
} from './dto/location.dto';
import {
  LOCATION_EVENT_NAME,
  LOCATION_FAMILY_HISTORY_MAX_DAYS,
} from './locations.constants';
import {
  FamilyCurrentLocationRow,
  LocationsRepository,
} from './locations.repository';
import { newestBattery, type DeviceBattery } from './newest-battery';

const cursorPayloadSchema = z
  .tuple([z.iso.datetime({ offset: true }), z.string().uuid()])
  .transform(([recordedAt, id]) => ({
    recordedAt: new Date(recordedAt),
    id,
  }));

/**
 * Seeing other members' positions: everyone, except a care manager whose
 * "Xem vị trí" was switched off (the owner always may).
 */
function holdsLocationPermission(viewer: {
  userId: string;
  canManageCare?: boolean | null;
  canViewLocation?: boolean | null;
  family?: { ownerUserId: string } | null;
}) {
  return (
    !viewer.canManageCare ||
    viewer.canViewLocation !== false ||
    viewer.family?.ownerUserId === viewer.userId
  );
}

@Injectable()
export class LocationsService {
  private readonly logger = new Logger(LocationsService.name);

  constructor(
    private readonly locationsRepository: LocationsRepository,
    private readonly familyAccess: FamilyAccessService,
    private readonly realtimeGateway: RealtimeGateway,
    private readonly geofenceEvaluation: GeofenceEvaluationService,
  ) {}

  async ingest(userId: string, deviceId: string, dto: IngestLocationDto) {
    let result;
    try {
      result = await this.locationsRepository.ingest(userId, deviceId, dto);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034'
      ) {
        throw new ConflictError(
          'Vị trí đang được cập nhật đồng thời; vui lòng thử lại',
          ErrorCode.INVALID_LOCATION,
        );
      }
      throw error;
    }

    if (result.outcome === 'not_found') this.throwDeviceNotFound();
    if (result.outcome === 'inactive') {
      throw new BusinessRuleError(
        ErrorCode.DEVICE_INACTIVE,
        'Thiết bị đã ngừng hoạt động',
      );
    }
    if (result.outcome === 'not_primary') {
      throw new BusinessRuleError(
        ErrorCode.DEVICE_NOT_PRIMARY,
        'Thiết bị không phải thiết bị định vị chính',
      );
    }

    const location = this.mapLocation(result.history);
    if (result.currentUpdated) {
      await this.geofenceEvaluation.publishCommittedTransitions(
        result.geofenceTransitions ?? [],
      );
      this.emitLiveLocation(
        userId,
        {
          ...location,
          batteryLevel: newestBattery(location, result.deviceBattery),
        },
        result.recipientUserIds,
      );
    }

    return { ...location, currentUpdated: result.currentUpdated };
  }

  async ingestBatch(
    userId: string,
    deviceId: string,
    dto: IngestBatchLocationDto,
  ) {
    let result;
    try {
      result = await this.locationsRepository.ingestBatch(
        userId,
        deviceId,
        dto,
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034'
      ) {
        throw new ConflictError(
          'Vị trí đang được cập nhật đồng thời; vui lòng thử lại',
          ErrorCode.INVALID_LOCATION,
        );
      }
      throw error;
    }

    if (result.outcome === 'not_found') this.throwDeviceNotFound();
    if (result.outcome === 'inactive') {
      throw new BusinessRuleError(
        ErrorCode.DEVICE_INACTIVE,
        'Thiết bị đã ngừng hoạt động',
      );
    }
    if (result.outcome === 'not_primary') {
      throw new BusinessRuleError(
        ErrorCode.DEVICE_NOT_PRIMARY,
        'Thiết bị không phải thiết bị định vị chính',
      );
    }

    await this.geofenceEvaluation.publishCommittedTransitions(
      result.geofenceTransitions ?? [],
    );

    const latest = result.latestHistory
      ? this.mapLocation(result.latestHistory)
      : null;
    if (result.currentUpdated && latest) {
      this.emitLiveLocation(
        userId,
        {
          ...latest,
          batteryLevel: newestBattery(latest, result.deviceBattery),
        },
        result.recipientUserIds,
      );
    }

    return {
      storedCount: result.storedCount,
      currentUpdated: result.currentUpdated,
      latest,
    };
  }

  private emitLiveLocation(
    userId: string,
    location: ReturnType<LocationsService['mapLocation']>,
    recipientUserIds: string[],
  ) {
    const payload = {
      userId,
      location: {
        latitude: location.latitude,
        longitude: location.longitude,
        accuracy: location.accuracy,
        speed: location.speed,
        heading: location.heading,
        batteryLevel: location.batteryLevel,
        recordedAt: location.recordedAt,
        updatedAt: location.createdAt,
      },
    };
    const recipients = new Set([userId, ...recipientUserIds]);
    recipients.forEach((recipientUserId) => {
      try {
        this.realtimeGateway.emitToUser(
          recipientUserId,
          LOCATION_EVENT_NAME,
          payload,
        );
      } catch {
        this.logger.warn('Realtime location delivery failed after commit');
      }
    });
  }

  async getOwnCurrent(userId: string) {
    const current = await this.locationsRepository.findOwnCurrent(userId);
    if (!current) this.throwLocationNotFound();
    return this.mapCurrent(current);
  }

  async getOwnHistory(userId: string, query: LocationHistoryQueryDto) {
    return this.listHistoryPage(userId, query, {
      from: query.from,
      to: query.to,
    });
  }

  async getFamilyMemberHistory(
    viewerId: string,
    familyId: string,
    memberId: string,
    query: LocationHistoryQueryDto,
  ) {
    const viewer = await this.familyAccess.requireAcceptedMember(
      viewerId,
      familyId,
    );
    const target = await this.locationsRepository.findHistoryTarget(
      familyId,
      memberId,
    );
    if (!target) {
      this.throwLocationNotFound();
    }
    // History of another member is only for someone who canManage them. A
    // care recipient (flag or under 18) cannot hide it; any other adult is
    // visible only while their sharing settings show them to this viewer.
    if (target.userId !== viewerId) {
      this.requireLocationPermission(viewer);
      const context = await this.familyAccess.evaluateCanManage(
        viewerId,
        memberId,
        familyId,
      );
      if (!context) {
        throw new ForbiddenError(
          'Không có quyền xem lịch sử vị trí của thành viên này',
          ErrorCode.FAMILY_ACCESS_DENIED,
        );
      }
      const visible =
        isEffectiveCareRecipient(context.target) ||
        (await this.locationsRepository.findFamilyMemberCurrentLocation(
          familyId,
          memberId,
          viewerId,
        )) !== null;
      if (!visible) {
        throw new ForbiddenError(
          'Thành viên này đang tắt chia sẻ vị trí với bạn',
          ErrorCode.FAMILY_ACCESS_DENIED,
        );
      }
    }
    const oldest =
      Date.now() - LOCATION_FAMILY_HISTORY_MAX_DAYS * 24 * 60 * 60 * 1000;
    const from = new Date(Math.max(query.from?.getTime() ?? 0, oldest));
    return this.listHistoryPage(target.userId, query, { from, to: query.to });
  }

  private async listHistoryPage(
    userId: string,
    query: LocationHistoryQueryDto,
    range: LocationHistoryRange,
  ) {
    const cursor = query.cursor ? this.decodeCursor(query.cursor) : undefined;
    const rows = await this.locationsRepository.listHistory(
      userId,
      query,
      cursor,
      range,
    );
    const hasMore = rows.length > query.limit;
    const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
    const last = pageRows.at(-1);
    return {
      data: pageRows.map((row) => this.mapLocation(row)),
      pagination: {
        limit: query.limit,
        nextCursor: hasMore && last ? this.encodeCursor(last) : null,
        hasMore,
      },
    };
  }

  async getFamilyCurrent(userId: string, familyId: string) {
    const viewer = await this.familyAccess.requireAcceptedMember(
      userId,
      familyId,
    );
    const rows = await this.locationsRepository.findFamilyCurrentLocations(
      familyId,
      userId,
    );
    const blind = !holdsLocationPermission(viewer);
    return rows
      .filter((row) => !blind || row.user_id === userId)
      .map((row) => this.mapFamilyCurrent(row));
  }

  async getFamilyMemberCurrent(
    userId: string,
    familyId: string,
    memberId: string,
  ) {
    const viewer = await this.familyAccess.requireAcceptedMember(
      userId,
      familyId,
    );
    const row = await this.locationsRepository.findFamilyMemberCurrentLocation(
      familyId,
      memberId,
      userId,
    );
    if (!row) this.throwLocationNotFound();
    if (row.user_id !== userId) this.requireLocationPermission(viewer);
    return this.mapFamilyCurrent(row);
  }

  async getViewers(userId: string) {
    return {
      viewerUserIds: await this.locationsRepository.listViewerUserIds(userId),
    };
  }

  async setViewers(userId: string, viewerUserIds: string[]) {
    const peers = new Set(
      await this.locationsRepository.findFamilyPeerUserIds(userId),
    );
    const invalid = viewerUserIds.filter((id) => !peers.has(id));
    if (invalid.length > 0) {
      throw new ValidationError(
        { invalidUserIds: invalid },
        'Chỉ chọn được thành viên cùng gia đình',
      );
    }
    await this.locationsRepository.replaceViewers(userId, viewerUserIds);
    return { viewerUserIds };
  }

  /** A manager whose "Xem vị trí" is off (02.9) sees only their own place. */
  private requireLocationPermission(
    viewer: Parameters<typeof holdsLocationPermission>[0],
  ) {
    if (!holdsLocationPermission(viewer)) {
      throw new ForbiddenError(
        'Bạn không có quyền xem vị trí thành viên khác',
        ErrorCode.FAMILY_ACCESS_DENIED,
      );
    }
  }

  private encodeCursor(row: { id: string; recordedAt: Date }): string {
    return Buffer.from(
      `${row.recordedAt.toISOString()}|${row.id}`,
      'utf8',
    ).toString('base64url');
  }

  private decodeCursor(cursor: string): LocationHistoryCursor {
    try {
      const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
      const parsed = cursorPayloadSchema.safeParse(decoded.split('|'));
      if (!parsed.success) throw new Error('invalid cursor');
      return parsed.data;
    } catch {
      throw new ValidationError(
        [{ path: ['cursor'], message: 'Cursor lịch sử vị trí không hợp lệ' }],
        'Cursor không hợp lệ',
      );
    }
  }

  private mapLocation(location: {
    id: string;
    latitude: Prisma.Decimal;
    longitude: Prisma.Decimal;
    accuracy: number | null;
    speed: number | null;
    heading: number | null;
    batteryLevel: number | null;
    recordedAt: Date;
    createdAt: Date;
  }) {
    return {
      id: location.id,
      latitude: Number(location.latitude),
      longitude: Number(location.longitude),
      accuracy: location.accuracy,
      speed: location.speed,
      heading: location.heading,
      batteryLevel: location.batteryLevel,
      recordedAt: location.recordedAt,
      createdAt: location.createdAt,
    };
  }

  private mapCurrent(location: {
    latitude: Prisma.Decimal;
    longitude: Prisma.Decimal;
    accuracy: number | null;
    speed: number | null;
    heading: number | null;
    batteryLevel: number | null;
    recordedAt: Date;
    updatedAt: Date;
    device?: DeviceBattery | null;
  }) {
    return {
      latitude: Number(location.latitude),
      longitude: Number(location.longitude),
      accuracy: location.accuracy,
      speed: location.speed,
      heading: location.heading,
      batteryLevel: newestBattery(location, location.device),
      recordedAt: location.recordedAt,
      updatedAt: location.updatedAt,
    };
  }

  private mapFamilyCurrent(row: FamilyCurrentLocationRow) {
    return {
      memberId: row.member_id,
      userId: row.user_id,
      familyLabel: row.family_label,
      displayName: row.display_name,
      isOwner: Boolean(row.owner_user_id && row.owner_user_id === row.user_id),
      canManageCare: Boolean(row.can_manage_care),
      isCareRecipient: isEffectiveCareRecipient({
        isCareRecipient: row.is_care_recipient,
        dateOfBirth: row.date_of_birth,
      }),
      isMinor: isMinor(row.date_of_birth),
      ageGroup: ageGroupOf(row.date_of_birth),
      isHired: Boolean(row.is_hired),
      careScopeMemberIds: row.care_scope_member_ids ?? [],
      profile: {
        fullName: row.full_name,
        avatarUrl: row.avatar_url,
      },
      location: {
        latitude: Number(row.latitude),
        longitude: Number(row.longitude),
        accuracy: row.accuracy,
        speed: row.speed,
        heading: row.heading,
        batteryLevel: row.battery_level,
        /** The phone that sent it, as named at registration ("Galaxy A14"). */
        deviceName: row.device_name ?? null,
        recordedAt: row.recorded_at,
        updatedAt: row.updated_at,
      },
    };
  }

  private throwDeviceNotFound(): never {
    throw new NotFoundError(
      'Không tìm thấy thiết bị',
      ErrorCode.DEVICE_NOT_FOUND,
    );
  }

  private throwLocationNotFound(): never {
    throw new NotFoundError(
      'Không tìm thấy vị trí được phép truy cập',
      ErrorCode.LOCATION_NOT_FOUND,
    );
  }
}
