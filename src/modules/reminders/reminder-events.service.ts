import { Injectable, Logger } from '@nestjs/common';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import { mapReminderLog } from './reminder-mappers';
import { REMINDER_LOG_UPDATED_EVENT } from './reminders.constants';
import { RemindersRepository } from './reminders.repository';

/** Tells the recipient and the family's managers that occurrences changed. */
@Injectable()
export class ReminderEventsService {
  private readonly logger = new Logger(ReminderEventsService.name);

  constructor(
    private readonly repository: RemindersRepository,
    private readonly realtime: RealtimeGateway,
  ) {}

  async emitAgendaChanged(
    ...schedules: Array<{
      familyId: string;
      creatorUserId: string;
      targets: ReadonlyArray<{ member: { id: string; userId: string } }>;
    }>
  ) {
    const recipients = new Set<string>();
    for (const schedule of schedules) {
      recipients.add(schedule.creatorUserId);
      for (const { member } of schedule.targets) {
        recipients.add(member.userId);
        try {
          for (const manager of await this.repository.managerUserIds(
            schedule.familyId,
            member.id,
          ))
            recipients.add(manager);
        } catch {
          this.logger.warn('Could not resolve agenda viewers');
        }
      }
    }
    for (const userId of recipients) {
      try {
        this.realtime.emitToUser(userId, 'reminder.agenda.changed', {});
      } catch {
        this.logger.warn('Reminder agenda refresh unavailable');
      }
    }
  }

  async emitLogsUpdated(logIds: string[], now = new Date()) {
    if (logIds.length === 0) return;
    try {
      const logs = await this.repository.findLogsForBroadcast(logIds);
      for (const log of logs) {
        const managers = await this.repository.managerUserIds(
          log.reminder.familyId,
          log.memberId,
        );
        const recipients = new Set([
          log.member.userId,
          log.reminder.creatorUserId,
          ...managers,
        ]);
        const payload = {
          ...mapReminderLog(log),
          occurredAt: now.toISOString(),
        };
        for (const userId of recipients) {
          this.realtime.emitToUser(userId, REMINDER_LOG_UPDATED_EVENT, payload);
        }
      }
    } catch {
      this.logger.warn('Reminder realtime delivery failed');
    }
  }
}
