import { Injectable, Logger } from '@nestjs/common';
import { ErrorCode } from '../../../common/constants/error-codes';
import { ConflictError, NotFoundError } from '../../../common/errors/app.error';
import { isMinor } from '../../../common/utils/age.util';
import { NotificationsService } from '../../notifications/notifications.service';
import { DOB_CHANGE_REQUEST_TTL_MS } from './dob-change.constants';
import { DobChangeRepository, DobRequestRow } from './dob-change.repository';
import { displayDob } from './dob-reviewers';

export type DobChangePlan =
  /** Write the new date now. */
  | { kind: 'apply'; notifyAdults: boolean }
  /** Keep the old date; a care manager decides. */
  | { kind: 'request' }
  /** Nothing to change. */
  | { kind: 'none' };

const iso = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;

@Injectable()
export class DobChangeService {
  private readonly logger = new Logger(DobChangeService.name);

  constructor(
    private readonly repository: DobChangeRepository,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * How a date-of-birth edit from [previous] to [next] is handled. Any
   * change by a minor, or one that makes an adult a minor, needs a care
   * manager; with none (not in a family, or the only manager) it applies
   * and the other adults are told.
   */
  async plan(
    userId: string,
    previous: Date | null,
    next: Date | null,
    now: Date,
  ): Promise<DobChangePlan> {
    if (iso(previous) === iso(next)) return { kind: 'none' };
    // A minor's every change waits for a care manager; an adult only when
    // the change crosses the 18-year line.
    const wasMinor = isMinor(previous, now);
    if (!wasMinor && !isMinor(next, now)) {
      return { kind: 'apply', notifyAdults: false };
    }
    const reviewers = await this.repository.reviewerIds(userId);
    return reviewers.length > 0
      ? { kind: 'request' }
      : { kind: 'apply', notifyAdults: true };
  }

  async submit(
    userId: string,
    previous: Date | null,
    next: Date | null,
    now: Date,
  ): Promise<DobRequestRow> {
    const request = await this.repository.submit({
      userId,
      requested: next,
      previous,
      expiresAt: new Date(now.getTime() + DOB_CHANGE_REQUEST_TTL_MS),
    });
    try {
      await this.notifications.processDobChangeRequest(request.id, now);
    } catch {
      this.logger.warn('Date-of-birth request notification failed');
    }
    return request;
  }

  /** After a direct change: no open request, and a heads-up if needed. */
  async applied(
    userId: string,
    plan: DobChangePlan,
    name: string,
    next: Date | null,
    now: Date,
  ): Promise<void> {
    try {
      await this.repository.cancelOpen(userId);
      if (plan.kind !== 'apply' || !plan.notifyAdults) return;
      const families = await this.repository.otherAdultsByFamily(userId, now);
      const becomesAdult = !isMinor(next, now);
      for (const family of families) {
        await this.notifications.notifyFamilyEvent({
          familyId: family.familyId,
          senderUserId: userId,
          recipientUserIds: family.userIds,
          type: 'dob_changed',
          title: `${name} đã sửa ngày sinh`,
          message:
            `${name} đã đổi ngày sinh thành ${displayDob(next)}. SafeNet giờ ` +
            `coi ${name} là ${becomesAdult ? 'người lớn' : 'trẻ em'}.`,
          metadata: {},
        });
      }
    } catch {
      this.logger.warn('Date-of-birth follow-up failed');
    }
  }

  pendingFor(userId: string, now: Date) {
    return this.repository.findOpen(userId, now);
  }

  /** The requester or one of their reviewers may read a request. */
  async get(viewerId: string, id: string, now = new Date()) {
    const request = await this.repository.findById(id);
    if (!request) throw this.notFound();
    const own = request.userId === viewerId;
    const reviewer =
      !own && (await this.repository.isReviewer(viewerId, request.userId));
    if (!own && !reviewer) throw this.notFound();
    return this.map(request, now, reviewer);
  }

  async decide(
    reviewerId: string,
    id: string,
    approve: boolean,
    now = new Date(),
  ) {
    const result = await this.repository.decide(id, reviewerId, approve, now);
    if (result.outcome === 'not_found') throw this.notFound();
    if (result.outcome === 'closed') {
      throw new ConflictError(
        'Yêu cầu này đã được xử lý hoặc đã hết hạn',
        ErrorCode.PROFILE_CHANGE_REQUEST_CLOSED,
      );
    }
    try {
      await this.notifications.processDobChangeDecision(result.request.id);
    } catch {
      this.logger.warn('Date-of-birth decision notification failed');
    }
    return this.map(result.request, now, false);
  }

  /** The public shape of a request (the profile's `pendingDateOfBirthChange`). */
  mapPending(request: DobRequestRow | null) {
    if (!request) return null;
    return {
      id: request.id,
      dateOfBirth: iso(request.requestedDateOfBirth),
      expiresAt: request.expiresAt,
    };
  }

  private map(request: DobRequestRow, now: Date, canDecide: boolean) {
    const expired = request.status === 'pending' && request.expiresAt <= now;
    return {
      id: request.id,
      userId: request.userId,
      memberName: request.user.fullName,
      status: expired ? 'expired' : request.status,
      previousDateOfBirth: iso(request.previousDateOfBirth),
      requestedDateOfBirth: iso(request.requestedDateOfBirth),
      becomesAdult: !isMinor(request.requestedDateOfBirth, now),
      expiresAt: request.expiresAt,
      decidedAt: request.decidedAt,
      decidedByName: request.decider?.fullName ?? null,
      canDecide: canDecide && request.status === 'pending' && !expired,
      createdAt: request.createdAt,
    };
  }

  private notFound() {
    return new NotFoundError(
      'Không tìm thấy yêu cầu sửa ngày sinh',
      ErrorCode.PROFILE_CHANGE_REQUEST_NOT_FOUND,
    );
  }
}
