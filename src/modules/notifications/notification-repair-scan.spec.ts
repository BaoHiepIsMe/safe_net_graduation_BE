import { NotificationRepairScan } from './notification-repair-scan';

describe('NotificationRepairScan', () => {
  const now = new Date('2026-12-14T10:00:00Z');
  const minutes = (n: number) => new Date(now.getTime() + n * 60_000);

  it('keeps recent events moving and catches up after extended downtime', async () => {
    const scan = new NotificationRepairScan();
    const list = jest
      .fn()
      .mockResolvedValueOnce(['recent'])
      .mockResolvedValueOnce(['old'])
      .mockResolvedValue([]);
    const collect = async (at: Date) => {
      const ids: string[] = [];
      for await (const id of scan.ids(at, list)) ids.push(id);
      return ids;
    };
    expect(await collect(now)).toEqual(['recent', 'old']);
    expect(list).toHaveBeenNthCalledWith(
      1,
      minutes(-30),
      minutes(-0.5),
      20,
      undefined,
    );
    expect(list).toHaveBeenNthCalledWith(
      2,
      minutes(-1440),
      minutes(-30),
      20,
      undefined,
    );
    await collect(minutes(1));
    expect(list).toHaveBeenCalledTimes(3);
    await collect(minutes(45));
    expect(list).toHaveBeenNthCalledWith(
      5,
      minutes(45 - 1440),
      minutes(15),
      20,
      undefined,
    );
  });

  it('moves beyond full batches even if the first events never get a recipient', async () => {
    const scan = new NotificationRepairScan();
    const list = jest
      .fn()
      .mockResolvedValueOnce(Array.from({ length: 20 }, (_, i) => String(i)))
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(['20'])
      .mockResolvedValue([]);
    const ids: string[] = [];
    for (const at of [now, minutes(1), minutes(2)]) {
      for await (const id of scan.ids(at, list)) ids.push(id);
    }
    expect(ids).toHaveLength(21);
    expect(ids.at(-1)).toBe('20');
    expect(list.mock.calls[2][3]).toBe('19');
    expect(list.mock.calls[3][3]).toBeUndefined();
  });
});
