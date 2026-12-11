import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { ErrorCode } from '../../common/constants/error-codes';
import {
  BusinessRuleError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../common/errors/app.error';
import { isEffectiveCareRecipient } from '../../common/utils/age.util';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import { isWithinHiredScope } from '../families/care-scope.util';
import { FamilyAccessService } from '../families/family-access.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  CameraFallDto,
  FallListQueryDto,
  ReportFallDto,
  ReviewFallDto,
} from './dto/fall-event.dto';
import {
  FALL_EVENT_REPORTED_EVENT,
  FALL_EVENT_UPDATED_EVENT,
  FALL_OUTCOME_STATUS,
} from './fall-events.constants';
import { FallEventRow, FallEventsRepository } from './fall-events.repository';

const cursorSchema = z
  .tuple([z.iso.datetime({ offset: true }), z.string().uuid()])
  .transform(([detectedAt, id]) => ({ detectedAt: new Date(detectedAt), id }));

@Injectable()
export class FallEventsService {
  private readonly logger = new Logger(FallEventsService.name);

  constructor(
    private readonly repository: FallEventsRepository,
    private readonly familyAccess: FamilyAccessService,
    private readonly realtime: RealtimeGateway,
    private readonly notifications: NotificationsService,
  ) {}

  /** The phone reports a fall once its countdown ended. */
  async report(userId: string, dto: ReportFallDto) {
    const { created, reused, marked } = await this.repository.report(
      userId,
      dto,
    );
    const rows = [...created, ...reused];
    const mapped = await this.mapAll(rows);
    for (const row of created) {
      await this.broadcast(FALL_EVENT_REPORTED_EVENT, row, mapped.get(row.id));
    }
    for (const row of marked) {
      await this.broadcast(FALL_EVENT_UPDATED_EVENT, row, mapped.get(row.id));
    }
    // Reused rows too: a phone retry fills in alerts a failed first attempt
    // missed (creation is idempotent per manager and fall).
    for (const row of rows) {
      await this.notifyUnanswered(row);
    }
    return { data: rows.map((row) => mapped.get(row.id)) };
  }

  /**
   * The camera AI saw a fall. It stays open (`detected`) and alerts the
   * care managers of the people the camera watches. Retries with the same
   * request id return the stored fall.
   */
  async reportFromCamera(cameraId: string, dto: CameraFallDto) {
    const result = await this.repository.reportFromCamera(cameraId, dto);
    if (result.outcome === 'not_found') {
      throw new NotFoundError('Camera not found', ErrorCode.CAMERA_NOT_FOUND);
    }
    if (result.outcome === 'disabled') {
      throw new BusinessRuleError(
        ErrorCode.CAMERA_INVALID_CONFIGURATION,
        'Camera chưa bật phát hiện té ngã',
      );
    }
    const mapped = (await this.mapAll([result.row])).get(result.row.id);
    if (result.outcome === 'created') {
      await this.broadcast(FALL_EVENT_REPORTED_EVENT, result.row, mapped);
    }
    await this.notifyUnanswered(result.row);
    return mapped;
  }

  /**
   * A fall with no SOS behind it would otherwise reach only open apps, so
   * the care managers also get a stored notification and an urgent push.
   * A fall that sent an SOS is already announced by that SOS; one a manager
   * already handled is skipped by the repository.
   */
  private async notifyUnanswered(row: FallEventRow) {
    if (row.status !== FALL_OUTCOME_STATUS.sos_failed) return;
    try {
      await this.notifications.processFallEvent(row.id);
    } catch {
      this.logger.warn('Fall notification delivery failed after commit');
    }
  }

  async list(userId: string, familyId: string, query: FallListQueryDto) {
    const visible = await this.visibleMemberIds(userId, familyId);
    if (query.memberId && !visible.includes(query.memberId)) {
      throw new ForbiddenError(
        'Bạn không xem được lịch sử té ngã của thành viên này',
        ErrorCode.FAMILY_ACCESS_DENIED,
      );
    }
    const cursor = query.cursor ? this.decodeCursor(query.cursor) : undefined;
    const rows = await this.repository.list(
      familyId,
      query.memberId ? [query.memberId] : visible,
      query,
      cursor,
      !query.memberId,
    );
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const last = page.at(-1);
    const mapped = await this.mapAll(page);
    return {
      data: page.map((row) => mapped.get(row.id)),
      pagination: {
        limit: query.limit,
        nextCursor:
          hasMore && last && last.detected_at
            ? this.encodeCursor(last.detected_at, last.id)
            : null,
        hasMore,
      },
    };
  }

  async detail(userId: string, familyId: string, fallEventId: string) {
    const row = await this.visibleRow(userId, familyId, fallEventId);
    return (await this.mapAll([row])).get(row.id);
  }

  /**
   * A care manager marks the fall handled or a false alarm, and for a
   * camera fall that does not say who fell, names the member.
   */
  async review(
    userId: string,
    familyId: string,
    fallEventId: string,
    dto: ReviewFallDto,
  ) {
    const row = await this.visibleRow(userId, familyId, fallEventId);
    const subjects = await this.subjectMemberIds(row);
    if (!(await this.canManageAny(userId, subjects, familyId))) {
      throw new ForbiddenError(
        'Chỉ người chăm sóc mới xử lý được cảnh báo té ngã',
        ErrorCode.FAMILY_ACCESS_DENIED,
      );
    }
    const now = new Date();
    if (dto.memberId !== undefined) {
      const assigned =
        row.member_id === null &&
        subjects.includes(dto.memberId) &&
        (await this.familyAccess.canManage(userId, dto.memberId, familyId)) &&
        (await this.repository.assignMember(row.id, dto.memberId, now));
      if (!assigned) {
        throw new BusinessRuleError(
          ErrorCode.FALL_EVENT_INVALID_STATE,
          'Không đổi được người bị té ngã của cảnh báo này',
        );
      }
    }
    if (
      dto.status !== undefined &&
      !(await this.repository.review(
        row.id,
        userId,
        { status: dto.status, note: dto.note },
        now,
      ))
    ) {
      throw new BusinessRuleError(
        ErrorCode.FALL_EVENT_ALREADY_RESOLVED,
        'Cảnh báo té ngã này đã được xử lý',
      );
    }
    const updated = await this.repository.findInFamily(familyId, row.id);
    if (!updated) this.notFound();
    const mapped = (await this.mapAll([updated])).get(updated.id);
    await this.broadcast(FALL_EVENT_UPDATED_EVENT, updated, mapped);
    return mapped;
  }

  /**
   * Members whose falls [userId] sees in [familyId]: themself, and the care
   * recipients they manage (a hired caregiver only within their scope).
   */
  private async visibleMemberIds(userId: string, familyId: string) {
    const me = await this.familyAccess.requireAcceptedMember(userId, familyId);
    if (!me.canManageCare) return [me.id];
    const members = await this.repository.familyMembers(familyId);
    return members
      .filter(
        (m) =>
          m.id === me.id ||
          (m.userId !== userId &&
            isEffectiveCareRecipient(m) &&
            isWithinHiredScope(me, m.id)),
      )
      .map((m) => m.id);
  }

  private async visibleRow(
    userId: string,
    familyId: string,
    fallEventId: string,
  ) {
    const visible = await this.visibleMemberIds(userId, familyId);
    const row = await this.repository.findInFamily(familyId, fallEventId);
    if (!row) this.notFound();
    const subjects = await this.subjectMemberIds(row);
    if (!subjects.some((id) => visible.includes(id))) this.notFound();
    return row;
  }

  /**
   * Who the fall may concern: its member, or for a camera fall nobody named
   * yet, every accepted member the camera watches.
   */
  private async subjectMemberIds(row: FallEventRow): Promise<string[]> {
    if (row.member_id) return [row.member_id];
    if (!row.camera_id) return [];
    const watched = await this.repository.monitoredMemberIds([row.camera_id]);
    return watched.get(row.camera_id) ?? [];
  }

  private async canManageAny(
    userId: string,
    memberIds: string[],
    familyId: string,
  ) {
    for (const memberId of memberIds) {
      if (await this.familyAccess.canManage(userId, memberId, familyId)) {
        return true;
      }
    }
    return false;
  }

  private async mapAll(rows: FallEventRow[]) {
    const sosIds = await this.repository.sosEventIds(
      rows.flatMap((r) =>
        r.sos_client_request_id && r.FamilyMember
          ? [
              {
                userId: r.FamilyMember.userId,
                clientRequestId: r.sos_client_request_id,
              },
            ]
          : [],
      ),
    );
    return new Map(
      rows.map((row) => [
        row.id,
        {
          id: row.id,
          familyId: row.family_id,
          // Null only for a camera fall nobody has said who it was yet.
          member: row.FamilyMember
            ? {
                memberId: row.FamilyMember.id,
                userId: row.FamilyMember.userId,
                displayName:
                  row.FamilyMember.displayName ??
                  row.FamilyMember.profile.fullName ??
                  null,
                avatarUrl: row.FamilyMember.profile.avatarUrl,
              }
            : null,
          sourceType: row.source_type,
          deviceId: row.device_id,
          camera: row.Camera
            ? { id: row.Camera.id, name: row.Camera.name }
            : null,
          confidence: row.confidence_score,
          status: row.status,
          location:
            row.latitude !== null && row.longitude !== null
              ? {
                  latitude: Number(row.latitude),
                  longitude: Number(row.longitude),
                }
              : null,
          detectedAt: row.detected_at,
          resolvedAt: row.resolved_at,
          resolvedBy: row.Profile
            ? { id: row.Profile.id, fullName: row.Profile.fullName }
            : null,
          note: row.note,
          falseAlarm: row.false_alarm_reported_at !== null,
          sosEventId: row.sos_client_request_id
            ? (sosIds.get(row.sos_client_request_id) ?? null)
            : null,
        },
      ]),
    );
  }

  /** Committed first; a delivery failure never undoes the record. */
  private async broadcast(event: string, row: FallEventRow, payload: unknown) {
    try {
      const recipients = new Set<string>();
      if (row.FamilyMember) recipients.add(row.FamilyMember.userId);
      for (const memberId of await this.subjectMemberIds(row)) {
        const managers = await this.familyAccess.listManagersFor(memberId);
        for (const manager of managers) recipients.add(manager.userId);
      }
      for (const userId of recipients) {
        this.realtime.emitToUser(userId, event, payload);
      }
    } catch {
      this.logger.warn('Fall event realtime delivery failed');
    }
  }

  private encodeCursor(date: Date, id: string) {
    return Buffer.from(`${date.toISOString()}|${id}`, 'utf8').toString(
      'base64url',
    );
  }

  private decodeCursor(value: string) {
    const parsed = cursorSchema.safeParse(
      Buffer.from(value, 'base64url').toString('utf8').split('|'),
    );
    if (!parsed.success) {
      throw new ValidationError(
        [{ path: ['cursor'], message: 'Invalid fall event cursor' }],
        'Invalid cursor',
      );
    }
    return parsed.data;
  }

  private notFound(): never {
    throw new NotFoundError(
      'Không tìm thấy cảnh báo té ngã',
      ErrorCode.FALL_EVENT_NOT_FOUND,
    );
  }
}
