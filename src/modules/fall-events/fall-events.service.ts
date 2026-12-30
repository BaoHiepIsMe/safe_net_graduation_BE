import { Injectable, Logger, Optional } from '@nestjs/common';
import { z } from 'zod';
import { ErrorCode } from '../../common/constants/error-codes';
import { isEffectiveCareRecipient } from '../../common/utils/age.util';
import {
  BusinessRuleError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from '../../common/errors/app.error';
import {
  hasCareHistory,
  isWithinHiredScope,
} from '../families/care-scope.util';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import { SupabaseService } from '../../infrastructure/supabase/supabase.service';
import { FamilyAccessService } from '../families/family-access.service';
import { NotificationRepairScan } from '../notifications/notification-repair-scan';
import { NotificationsService } from '../notifications/notifications.service';
import {
  CameraFallDto,
  CameraFallSnapshotDto,
  FallListQueryDto,
  FallSummaryQueryDto,
  ReportFallDto,
  ReviewFallDto,
} from './dto/fall-event.dto';
import {
  FALL_EVENT_REPORTED_EVENT,
  FALL_EVENT_UPDATED_EVENT,
  FALL_OUTCOME_STATUS,
  FALL_SNAPSHOT_BUCKET,
  FALL_SNAPSHOT_MAX_BYTES,
  FALL_SNAPSHOT_URL_TTL_SECONDS,
  FALL_STATUSES,
} from './fall-events.constants';
import { FallEventRow, FallEventsRepository } from './fall-events.repository';

const cursorSchema = z
  .tuple([z.iso.datetime({ offset: true }), z.string().uuid()])
  .transform(([detectedAt, id]) => ({ detectedAt: new Date(detectedAt), id }));

/** JPEG files start with the SOI marker followed by another marker. */
const isJpeg = (bytes: Buffer) =>
  bytes.length > 3 &&
  bytes[0] === 0xff &&
  bytes[1] === 0xd8 &&
  bytes[2] === 0xff;

@Injectable()
export class FallEventsService {
  private readonly logger = new Logger(FallEventsService.name);

  private readonly repairScan = new NotificationRepairScan();

  constructor(
    private readonly repository: FallEventsRepository,
    private readonly familyAccess: FamilyAccessService,
    private readonly realtime: RealtimeGateway,
    private readonly notifications: NotificationsService,
    @Optional() private readonly supabase?: SupabaseService,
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
   * The camera AI attaches the frame it saw, after the alert went out so
   * the alert never waits for an upload. The JPEG goes to the private
   * bucket; the app only ever gets a short-lived signed URL. Sending it
   * again replaces the same object.
   */
  async attachCameraSnapshot(
    cameraId: string,
    fallEventId: string,
    dto: CameraFallSnapshotDto,
  ) {
    const image = Buffer.from(dto.imageBase64, 'base64');
    if (image.length > FALL_SNAPSHOT_MAX_BYTES || !isJpeg(image)) {
      throw new ValidationError(
        [{ path: ['imageBase64'], message: 'Expected one JPEG up to 512 KB' }],
        'Ảnh té ngã không hợp lệ',
      );
    }
    const row = await this.repository.findCameraFall(cameraId, fallEventId);
    if (!row) this.notFound();
    if (!this.supabase) {
      throw new ServiceUnavailableError('Chưa cấu hình nơi lưu ảnh té ngã');
    }
    const path = `${row.family_id}/${row.id}.jpg`;
    let failed = true;
    try {
      const { error } = await this.supabase
        .getAdminAuthClient()
        .storage.from(FALL_SNAPSHOT_BUCKET)
        .upload(path, image, { contentType: 'image/jpeg', upsert: true });
      failed = Boolean(error);
    } catch {
      failed = true;
    }
    if (failed) {
      this.logger.warn('Fall snapshot upload failed');
      throw new ServiceUnavailableError('Không lưu được ảnh té ngã');
    }
    const updated = await this.repository.setSnapshotPath(
      row.id,
      path,
      new Date(),
    );
    const mapped = (await this.mapAll([updated])).get(updated.id);
    await this.broadcast(FALL_EVENT_UPDATED_EVENT, updated, mapped);
    return mapped;
  }

  /**
   * A fall with no SOS behind it would otherwise reach only open apps, so
   * the care managers also get a stored notification and an urgent push.
   * The repository skips a fall that its own SOS announced (not one during
   * an earlier SOS) and one a manager already handled.
   */
  private async notifyUnanswered(row: FallEventRow) {
    if (
      row.camera_alerts_muted ||
      (row.status !== FALL_OUTCOME_STATUS.sos_failed &&
        row.status !== FALL_OUTCOME_STATUS.sos_sent)
    )
      return;
    try {
      await this.notifications.processFallEvent(row.id);
    } catch {
      this.logger.warn('Fall notification delivery failed after commit');
    }
  }

  /**
   * Stores the fall alerts a report could not store after the fall
   * committed, for the repair scheduler. Creation is idempotent per
   * recipient and fall. One failure never stops the others.
   */
  async repairMissingNotifications(now = new Date()) {
    const ids = this.repairScan.ids(now, (from, to, limit, after) =>
      this.repository.listOpenIdsForRepair(from, to, limit, after),
    );
    let repaired = 0;
    for await (const id of ids) {
      try {
        repaired += (await this.notifications.processFallEvent(id)).length;
      } catch {
        this.logger.warn('Fall notification repair failed');
      }
    }
    return repaired;
  }

  async list(userId: string, familyId: string, query: FallListQueryDto) {
    const visible = await this.visibleMemberIds(userId, familyId);
    this.requireVisible(visible, query.memberId);
    const cursor = query.cursor ? this.decodeCursor(query.cursor) : undefined;
    const rows = await this.repository.list(
      familyId,
      query.memberId ? [query.memberId] : visible,
      query,
      cursor,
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

  /**
   * How many falls [list] shows over the period, per status, so the
   * history counts every page and not only the loaded ones.
   */
  async summary(userId: string, familyId: string, query: FallSummaryQueryDto) {
    const visible = await this.visibleMemberIds(userId, familyId);
    this.requireVisible(visible, query.memberId);
    const counts = await this.repository.countByStatus(
      familyId,
      query.memberId ? [query.memberId] : visible,
      { since: query.since, until: query.until },
    );
    const byStatus = Object.fromEntries(
      FALL_STATUSES.map((status) => [status, counts.get(status) ?? 0]),
    ) as Record<(typeof FALL_STATUSES)[number], number>;
    return {
      since: query.since ?? null,
      until: query.until ?? null,
      total: [...counts.values()].reduce((sum, n) => sum + n, 0),
      byStatus,
    };
  }

  private requireVisible(visible: string[], memberId?: string) {
    if (memberId && !visible.includes(memberId)) {
      throw new ForbiddenError(
        'Bạn không xem được lịch sử té ngã của thành viên này',
        ErrorCode.FAMILY_ACCESS_DENIED,
      );
    }
  }

  async detail(userId: string, familyId: string, fallEventId: string) {
    const row = await this.visibleRow(userId, familyId, fallEventId);
    return (await this.mapAll([row])).get(row.id);
  }

  /** A care manager marks the fall handled or a false alarm. */
  async review(
    userId: string,
    familyId: string,
    fallEventId: string,
    dto: ReviewFallDto,
  ) {
    const row = await this.visibleRow(userId, familyId, fallEventId, 'review');
    const subjects = await this.subjectMemberIds(row);
    if (!(await this.canManageAny(userId, subjects, familyId))) {
      throw new ForbiddenError(
        'Chỉ người chăm sóc mới xử lý được cảnh báo té ngã',
        ErrorCode.FAMILY_ACCESS_DENIED,
      );
    }
    if (
      !(await this.repository.review(
        row.id,
        userId,
        { status: dto.status, note: dto.note },
        new Date(),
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
   * Members whose falls [userId] sees in [familyId]: themself, and eligible family members
   * they manage (a hired caregiver only within their scope).
   */
  private async visibleMemberIds(
    userId: string,
    familyId: string,
    action: 'read' | 'review' = 'read',
    camera = false,
  ) {
    const me = await this.familyAccess.requireAcceptedMember(userId, familyId);
    if (!me.canManageCare) return [me.id];
    const members = await this.repository.familyMembers(familyId);
    return members
      .filter(
        (m) =>
          m.id === me.id ||
          (m.userId !== userId &&
            (camera ||
              (action === 'read'
                ? hasCareHistory(m)
                : isEffectiveCareRecipient(m))) &&
            isWithinHiredScope(me, m.id)),
      )
      .map((m) => m.id);
  }

  private async visibleRow(
    userId: string,
    familyId: string,
    fallEventId: string,
    action: 'read' | 'review' = 'read',
  ) {
    const row = await this.repository.findInFamily(familyId, fallEventId);
    const visible = await this.visibleMemberIds(
      userId,
      familyId,
      action,
      row?.source_type === 'camera',
    );
    if (!row) this.notFound();
    const subjects = await this.subjectMemberIds(row);
    if (!subjects.some((id) => visible.includes(id))) this.notFound();
    return row;
  }

  /**
   * Who the fall may concern: its member, or for a camera fall, every
   * accepted member the camera watches (it does not know who fell).
   */
  private async subjectMemberIds(row: FallEventRow): Promise<string[]> {
    if (row.source_type !== 'camera' || !row.camera_id) {
      return row.member_id ? [row.member_id] : [];
    }
    const watched = await this.repository.monitoredMemberIds([row.camera_id]);
    const ids = watched.get(row.camera_id) ?? [];
    // Older camera falls may still name a member.
    return row.member_id && !ids.includes(row.member_id)
      ? [...ids, row.member_id]
      : ids;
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
    const snapshots = await this.signSnapshots(rows);
    return new Map(
      rows.map((row) => [
        row.id,
        {
          id: row.id,
          familyId: row.family_id,
          // Null for a camera fall: the camera does not know who fell.
          member:
            row.FamilyMember && row.source_type !== 'camera'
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
          /** The phone that felt the fall, as registered ("Đồng hồ"). */
          deviceName: row.Device?.deviceName ?? null,
          camera: row.Camera
            ? {
                id: row.Camera.id,
                name: row.Camera.name,
                /** Where the camera is ("Phòng khách"); a camera fall has no GPS. */
                locationLabel: row.Camera.locationLabel,
              }
            : null,
          confidence: row.confidence_score,
          /**
           * Signed URL of the camera's frame, valid for
           * FALL_SNAPSHOT_URL_TTL_SECONDS; null with no snapshot (or when
           * signing failed). Ask for the fall again for a fresh URL.
           */
          snapshotUrl: snapshots.get(row.id) ?? null,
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
          sosEventId:
            row.sos_client_request_id && row.FamilyMember
              ? (sosIds.get(
                  `${row.FamilyMember.userId}:${row.sos_client_request_id}`,
                ) ?? null)
              : null,
        },
      ]),
    );
  }

  /** Signed snapshot URLs keyed by fall id; a signing failure gives none. */
  private async signSnapshots(rows: FallEventRow[]) {
    const urls = new Map<string, string>();
    const paths = new Map<string, string>();
    for (const row of rows) {
      if (row.source_type === 'camera' && row.image_url) {
        paths.set(row.image_url, row.id);
      }
    }
    if (paths.size === 0 || !this.supabase) return urls;
    try {
      const { data, error } = await this.supabase
        .getAdminAuthClient()
        .storage.from(FALL_SNAPSHOT_BUCKET)
        .createSignedUrls([...paths.keys()], FALL_SNAPSHOT_URL_TTL_SECONDS);
      if (error || !data) return urls;
      for (const item of data) {
        const id = item.path ? paths.get(item.path) : undefined;
        if (id && item.signedUrl) urls.set(id, item.signedUrl);
      }
    } catch {
      this.logger.warn('Failed to sign fall snapshot URLs');
    }
    return urls;
  }

  /** Committed first; a delivery failure never undoes the record. */
  private async broadcast(event: string, row: FallEventRow, payload: unknown) {
    if (row.camera_alerts_muted) return;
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
