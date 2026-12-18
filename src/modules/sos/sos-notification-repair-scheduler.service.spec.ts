import { SosNotificationRepairSchedulerService } from './sos-notification-repair-scheduler.service';
import { SosService } from './sos.service';

describe('SosNotificationRepairSchedulerService', () => {
  const setup = () => {
    const sos = { repairMissingNotifications: jest.fn().mockResolvedValue(0) };
    return {
      sos,
      scheduler: new SosNotificationRepairSchedulerService(
        sos as unknown as SosService,
      ),
    };
  };

  it('runs one repair at a time', async () => {
    const { sos, scheduler } = setup();
    let finish: (value: number) => void = () => undefined;
    sos.repairMissingNotifications.mockReturnValueOnce(
      new Promise<number>((resolve) => (finish = resolve)),
    );
    const now = new Date('2026-12-14T10:00:00.000Z');

    const first = scheduler.runDue(now);
    await scheduler.runDue(now);
    finish(0);
    await first;

    expect(sos.repairMissingNotifications).toHaveBeenCalledTimes(1);
    expect(sos.repairMissingNotifications).toHaveBeenCalledWith(now);
  });

  it('survives a failed sweep and runs again next time', async () => {
    const { sos, scheduler } = setup();
    sos.repairMissingNotifications.mockRejectedValueOnce(new Error('db down'));

    await expect(scheduler.runDue()).resolves.toBeUndefined();
    await scheduler.runDue();

    expect(sos.repairMissingNotifications).toHaveBeenCalledTimes(2);
  });
});
