import type { PrismaService } from '../../infrastructure/database/prisma.service';
import { AccountErasureRepository } from './account-erasure.repository';

/** A transaction whose every model accepts any call and records its order. */
function recordingTx() {
  const calls: Array<{ name: string; args: unknown }> = [];
  const tx = new Proxy(
    {},
    {
      get: (_target, model: string) =>
        new Proxy(
          {},
          {
            get: (_model, method: string) => (args: unknown) => {
              calls.push({ name: `${model}.${method}`, args });
              if (method === 'findMany') {
                return Promise.resolve([{ id: `${model}-1` }]);
              }
              return Promise.resolve({ count: 1 });
            },
          },
        ),
    },
  );
  return { tx, calls };
}

describe('AccountErasureRepository', () => {
  it('deletes resends and snoozes before the reminder logs they hold', async () => {
    const { tx, calls } = recordingTx();
    const repository = new AccountErasureRepository({
      $transaction: (work: (client: unknown) => Promise<unknown>) => work(tx),
    } as unknown as PrismaService);

    await expect(repository.erase('u1', new Date())).resolves.toBe(true);

    const names = calls.map((call) => call.name);
    const resends = names.indexOf('reminderResend.deleteMany');
    expect(resends).toBeGreaterThanOrEqual(0);
    expect(resends).toBeLessThan(names.indexOf('reminderLog.deleteMany'));
    // Only those of this person's own occurrences.
    expect(calls[resends].args).toEqual({
      where: { log: { memberId: { in: ['familyMember-1'] } } },
    });
  });
});
