import { createHash } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { ErrorCode } from '../../common/constants/error-codes';
import {
  AppError,
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../common/errors/app.error';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import { NotificationRepairScan } from '../notifications/notification-repair-scan';
import { NotificationsService } from '../notifications/notifications.service';
import {
  CreateSosContactDto,
  SosContactListQueryDto,
  SosHistoryCursor,
  SosHistoryQueryDto,
  TriggerSosDto,
  UpdateSosContactDto,
  UpdateSosLocationDto,
} from './dto/sos.dto';
import {
  SOS_CANCELLED_EVENT,
  SOS_CREATED_EVENT,
  SOS_LOCATION_UPDATED_EVENT,
  SOS_RESOLVED_EVENT,
  SosStatus,
} from './sos.constants';
import { bestSosLocation, mapSosEvent, sosRecipientCount } from './sos.mapper';
import { SosRepository } from './sos.repository';

const cursorSchema = z
  .tuple([z.iso.datetime({ offset: true }), z.string().uuid()])
  .transform(([triggeredAt, id]) => ({
    triggeredAt: new Date(triggeredAt),
    id,
  }));

@Injectable()
export class SosService {
  private readonly logger = new Logger(SosService.name);

  private readonly repairScan = new NotificationRepairScan();

  constructor(
    private readonly repository: SosRepository,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeGateway,
  ) {}

  async createContact(userId: string, dto: CreateSosContactDto) {
    const result = await this.repository.createContact(userId, dto);
    if (result.outcome === 'duplicate') this.contactDuplicate();
    if (result.outcome === 'invalid_link') this.invalidContactLink();
    return result.contact;
  }

  async listContacts(userId: string, query: SosContactListQueryDto) {
    const { rows, total } = await this.repository.listContacts(userId, query);
    return {
      data: rows,
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit),
      },
    };
  }

  async updateContact(
    userId: string,
    contactId: string,
    dto: UpdateSosContactDto,
  ) {
    const result = await this.repository.updateContact(userId, contactId, dto);
    if (result.outcome === 'not_found') this.contactNotFound();
    if (result.outcome === 'duplicate') this.contactDuplicate();
    if (result.outcome === 'invalid_link') this.invalidContactLink();
    return result.contact;
  }

  async deleteContact(userId: string, contactId: string) {
    const result = await this.repository.deleteContact(userId, contactId);
    if (result.count === 0) this.contactNotFound();
  }

  async trigger(userId: string, dto: TriggerSosDto) {
    const fingerprint = this.fingerprint(dto);
    const result = await this.repository.trigger(userId, dto, fingerprint);
    if (result.outcome === 'idempotency_conflict') {
      throw new ConflictError(
        'The client request ID was already used with different SOS data',
        ErrorCode.SOS_IDEMPOTENCY_CONFLICT,
      );
    }
    if (result.outcome === 'already_active') {
      throw new AppError(
        ErrorCode.SOS_ALREADY_ACTIVE,
        'An SOS incident is already active',
        HttpStatus.CONFLICT,
        { activeClientRequestId: result.activeClientRequestId },
      );
    }
    if (result.outcome === 'invalid_device') {
      throw new NotFoundError('Device not found', ErrorCode.DEVICE_NOT_FOUND);
    }

    // Use the recipients checked during notification creation, not the older
    // incident snapshot. The sender's devices also hear about a new SOS.
    const emitCreated = (
      created: ReadonlyArray<{ recipientUserId: string }>,
    ) => {
      const recipients = created.map((item) => item.recipientUserId);
      if (result.outcome === 'created') recipients.push(userId);
      if (recipients.length > 0) this.emitSosCreated(result.event, recipients);
    };
    try {
      await this.notifications.processSosEvent(result.event.id, emitCreated);
    } catch {
      this.logger.warn('SOS notification persistence failed');
    }

    return this.mapEvent(result.event, userId);
  }

  /**
   * Stores the SOS notifications a trigger could not store after its
   * incident committed, for the repair scheduler. Recipients alerted here
   * also get `sos.created`; creation is idempotent per recipient, so nobody
   * is alerted twice. One failure never stops the others.
   */
  async repairMissingNotifications(now = new Date()) {
    const ids = this.repairScan.ids(now, (from, to, limit, after) =>
      this.repository.listEventIdsMissingNotifications(from, to, limit, after),
    );
    let repaired = 0;
    for await (const id of ids) {
      try {
        const event = await this.repository.findForRealtime(id);
        if (event?.status !== 'active') continue;
        const created = await this.notifications.processSosEvent(
          id,
          (stored) => {
            if (stored.length === 0) return;
            this.emitSosCreated(
              event,
              stored.map((item) => item.recipientUserId),
            );
          },
        );
        repaired += created.length;
      } catch {
        this.logger.warn('SOS notification repair failed');
      }
    }
    return repaired;
  }

  async history(userId: string, query: SosHistoryQueryDto) {
    const cursor = query.cursor ? this.decodeCursor(query.cursor) : undefined;
    const [rows, summary] = await Promise.all([
      this.repository.listHistory(userId, query, cursor),
      // Counts only with the first page; later pages keep the same totals.
      cursor ? null : this.repository.countHistory(userId, query.scope),
    ]);
    const hasMore = rows.length > query.limit;
    const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
    const last = pageRows.at(-1);
    return {
      data: pageRows.map((row) => ({
        ...this.mapEvent(row, userId),
        recipientCount: sosRecipientCount(row),
      })),
      pagination: {
        limit: query.limit,
        nextCursor: hasMore && last ? this.encodeCursor(last) : null,
        hasMore,
      },
      ...(summary ? { summary } : {}),
    };
  }

  async detail(userId: string, eventId: string) {
    const event = await this.repository.findAuthorized(userId, eventId);
    if (!event) this.eventNotFound();
    return {
      ...this.mapEvent(event, userId),
      canResolve: await this.repository.canResolve(userId, event),
    };
  }

  async updateLocation(
    userId: string,
    eventId: string,
    dto: UpdateSosLocationDto,
  ) {
    const result = await this.repository.updateLocation(userId, eventId, dto);
    if (result.outcome === 'not_found') this.eventNotFound();
    if (result.outcome === 'invalid_state') {
      throw new BusinessRuleError(
        ErrorCode.SOS_INVALID_STATE,
        `Cannot update the location of a ${result.currentStatus} SOS incident`,
      );
    }
    if (result.outcome === 'updated') {
      await this.emitToAuthorizedRecipients(
        result.event,
        SOS_LOCATION_UPDATED_EVENT,
        {
          id: result.event.id,
          status: result.event.status,
          locationAvailable: true,
          recordedAt: result.event.latestRecordedAt,
        },
      );
    }
    return this.mapEvent(result.event, userId);
  }

  resolve(userId: string, eventId: string) {
    return this.transition(userId, eventId, 'resolved');
  }

  cancel(userId: string, eventId: string) {
    return this.transition(userId, eventId, 'cancelled');
  }

  private async transition(userId: string, eventId: string, target: SosStatus) {
    const result = await this.repository.transition(userId, eventId, target);
    if (result.outcome === 'not_found') this.eventNotFound();
    if (result.outcome === 'forbidden') {
      throw new ForbiddenError(
        'Chỉ chủ nhóm hoặc người quản lý mới kết thúc được SOS này',
      );
    }
    if (result.outcome === 'invalid_state') {
      throw new BusinessRuleError(
        ErrorCode.SOS_INVALID_STATE,
        `Cannot change a ${result.currentStatus} SOS incident to ${target}`,
      );
    }
    if (result.outcome === 'updated') {
      await this.emitToAuthorizedRecipients(
        result.event,
        target === 'resolved' ? SOS_RESOLVED_EVENT : SOS_CANCELLED_EVENT,
        {
          id: result.event.id,
          status: result.event.status,
          occurredAt:
            target === 'resolved'
              ? result.event.resolvedAt
              : result.event.cancelledAt,
          // Null when the sender ended it: only then are they known to be safe.
          resolvedBy: result.event.resolver ?? null,
        },
      );
    }
    return this.mapEvent(result.event, userId);
  }

  private emitToRecipients(
    recipientUserIds: string[],
    event: string,
    payload: Record<string, unknown>,
  ) {
    [...new Set(recipientUserIds)].forEach((recipientUserId) => {
      try {
        this.realtime.emitToUser(recipientUserId, event, payload);
      } catch {
        this.logger.warn('SOS realtime delivery failed');
      }
    });
  }

  /**
   * Realtime for an existing incident: the actor (other devices) plus the
   * recipients who still share an active family with them, resolved fresh.
   */
  private async emitToAuthorizedRecipients(
    event: { id: string; actorUserId: string },
    name: string,
    payload: Record<string, unknown>,
  ) {
    let recipientUserIds: string[];
    try {
      recipientUserIds = await this.repository.listAuthorizedRecipientIds(
        event.id,
        event.actorUserId,
      );
    } catch {
      this.logger.warn('SOS realtime recipient lookup failed');
      return;
    }
    this.emitToRecipients(
      [event.actorUserId, ...recipientUserIds],
      name,
      payload,
    );
  }

  private emitSosCreated(event: any, recipientUserIds: string[]) {
    const location = bestSosLocation(event);
    this.emitToRecipients(recipientUserIds, SOS_CREATED_EVENT, {
      id: event.id,
      status: event.status,
      actor: event.actor,
      locationAvailable: location !== null,
      triggeredAt: event.triggeredAt,
      pressedAt: event.pressedAt ?? null,
    });
  }

  private mapEvent(row: any, viewerUserId: string) {
    return mapSosEvent(row, viewerUserId);
  }

  private fingerprint(dto: TriggerSosDto) {
    return createHash('sha256')
      .update(
        JSON.stringify({
          deviceId: dto.deviceId ?? null,
          message: dto.message ?? null,
        }),
      )
      .digest('hex');
  }

  private encodeCursor(row: { id: string; triggeredAt: Date }) {
    return Buffer.from(
      `${row.triggeredAt.toISOString()}|${row.id}`,
      'utf8',
    ).toString('base64url');
  }

  private decodeCursor(cursor: string): SosHistoryCursor {
    try {
      const parsed = cursorSchema.safeParse(
        Buffer.from(cursor, 'base64url').toString('utf8').split('|'),
      );
      if (!parsed.success) throw new Error('invalid cursor');
      return parsed.data;
    } catch {
      throw new ValidationError(
        [{ path: ['cursor'], message: 'Invalid SOS history cursor' }],
        'Invalid cursor',
      );
    }
  }

  private eventNotFound(): never {
    throw new NotFoundError(
      'SOS event not found',
      ErrorCode.SOS_EVENT_NOT_FOUND,
    );
  }

  private contactNotFound(): never {
    throw new NotFoundError(
      'Emergency contact not found',
      ErrorCode.EMERGENCY_CONTACT_NOT_FOUND,
    );
  }

  private contactDuplicate(): never {
    throw new ConflictError(
      'An emergency contact with this phone already exists',
      ErrorCode.EMERGENCY_CONTACT_ALREADY_EXISTS,
    );
  }

  private invalidContactLink(): never {
    throw new BusinessRuleError(
      ErrorCode.EMERGENCY_CONTACT_INVALID,
      'A linked SafeNet contact must be another accepted member of an active shared family',
    );
  }
}
