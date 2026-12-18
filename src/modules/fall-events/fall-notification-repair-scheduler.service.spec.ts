import { FallNotificationRepairSchedulerService } from './fall-notification-repair-scheduler.service';
import { FallEventsService } from './fall-events.service';

describe('FallNotificationRepairSchedulerService', () => {
  const setup = () => {
    const falls = {
      repairMissingNotifications: jest.fn().mockResolvedValue(0),
    };
    return {
      falls,
      scheduler: new FallNotificationRepairSchedulerService(
        falls as unknown as FallEventsService,
      ),
    };
  };

  it('runs one repair at a time', async () => {
    const { falls, scheduler } = setup();
    let finish: (value: number) => void = () => undefined;
    falls.repairMissingNotifications.mockReturnValueOnce(
      new Promise<number>((resolve) => (finish = resolve)),
    );
    const now = new Date('2026-12-14T10:00:00.000Z');

    const first = scheduler.runDue(now);
    await scheduler.runDue(now);
    finish(0);
    await first;

    expect(falls.repairMissingNotifications).toHaveBeenCalledTimes(1);
    expect(falls.repairMissingNotifications).toHaveBeenCalledWith(now);
  });

  it('survives a failed sweep and runs again next time', async () => {
    const { falls, scheduler } = setup();
    falls.repairMissingNotifications.mockRejectedValueOnce(
      new Error('db down'),
    );

    await expect(scheduler.runDue()).resolves.toBeUndefined();
    await scheduler.runDue();

    expect(falls.repairMissingNotifications).toHaveBeenCalledTimes(2);
  });
});
