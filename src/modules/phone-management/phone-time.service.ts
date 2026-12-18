import { Injectable, Logger } from '@nestjs/common';
import { NotificationsService } from '../notifications/notifications.service';
import { CreatedNotifications } from '../notifications/source-notifications';
import { PhoneTimeRepository } from './phone-time.repository';

@Injectable()
export class PhoneTimeService {
  private readonly logger = new Logger(PhoneTimeService.name);
  constructor(
    private readonly repository: PhoneTimeRepository,
    private readonly notifications: NotificationsService,
  ) {}
  status(userId: string) {
    return this.repository.status(userId);
  }
  get(userId: string, id: string) {
    return this.repository.get(userId, id);
  }
  effectiveRules<
    T extends { memberId: string; dailyLimitMinutes: number | null },
  >(userId: string, rules: T[]) {
    return this.repository.effectiveRules(userId, rules);
  }
  async request(userId: string, key: string) {
    const result = await this.repository.request(userId, key);
    await this.deliver(result.notifications);
    return result.request;
  }
  async decide(userId: string, id: string, approve: boolean, reason?: string) {
    const result = await this.repository.decide(userId, id, approve, reason);
    await this.deliver(result.notifications);
    return result.request;
  }
  async onUsage(userId: string, memberId: string) {
    try {
      await this.deliver(
        await this.repository.limitNotifications(userId, memberId),
      );
    } catch {
      this.logger.warn(
        'Screen-time notice will be retried on the next usage report',
      );
    }
  }
  private async deliver(created: CreatedNotifications) {
    try {
      await this.notifications.publishCommitted(created);
    } catch {
      this.logger.warn('Screen-time notification saved; push delivery pending');
    }
  }
}
