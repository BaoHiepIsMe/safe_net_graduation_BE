import type { PrismaService } from '../../infrastructure/database/prisma.service';
import { AccountRepository } from './account.repository';

function setup(sos: { id: string } | null) {
  const tx = {
    profile: {
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ dateOfBirth: new Date('1990-01-01') }),
      update: jest.fn().mockResolvedValue({ id: 'u1' }),
    },
    family: { findFirst: jest.fn().mockResolvedValue(null) },
    familyMember: { findFirst: jest.fn().mockResolvedValue(null) },
    sosEvent: { findFirst: jest.fn().mockResolvedValue(sos) },
  };
  const repository = new AccountRepository({
    $transaction: (work: (client: unknown) => Promise<unknown>) => work(tx),
  } as unknown as PrismaService);
  const request = () => {
    const now = new Date('2030-01-01T00:00:00Z');
    return repository.requestDeletion('u1', now, now, null);
  };
  return { tx, request };
}

describe('AccountRepository.requestDeletion', () => {
  it('leaves the account alone while its SOS is still active', async () => {
    const { tx, request } = setup({ id: 'sos-1' });
    await expect(request()).resolves.toBe('sos_active');
    expect(tx.sosEvent.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { actorUserId: 'u1', status: 'active' },
      }),
    );
    expect(tx.profile.update).not.toHaveBeenCalled();
  });

  it('locks the account when no SOS is running', async () => {
    const { tx, request } = setup(null);
    await expect(request()).resolves.toBe('requested');
    expect(tx.profile.update).toHaveBeenCalledTimes(1);
  });
});
