import { ConflictError } from '../../common/errors/app.error';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { FallEventsRepository } from './fall-events.repository';

describe('camera alert preferences at detection time', () => {
  it.each([true, false])(
    'persists the fall with familyAlertsEnabled=%s',
    async (enabled) => {
      const tx = {
        $queryRaw: jest.fn(),
        camera: {
          findFirst: jest.fn().mockResolvedValue({
            familyId: 'family',
            fallDetectionEnabled: true,
            familyAlertsEnabled: enabled,
            monitoredMembers: [{ memberId: 'first' }, { memberId: 'second' }],
          }),
        },
        fallEvent: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({ id: 'fall' }),
        },
      };
      const prisma = {
        $transaction: (work: (client: typeof tx) => Promise<unknown>) =>
          work(tx),
      };
      const repo = new FallEventsRepository(prisma as unknown as PrismaService);
      const result = await repo.reportFromCamera('camera', {
        clientRequestId: 'request',
        detectedAt: '2026-12-15T08:30:00.000Z',
        confidence: 0.94,
      });
      expect(result.outcome).toBe('created');
      expect(
        tx.camera.findFirst.mock.calls[0][0].select.familyAlertsEnabled,
      ).toBe(true);
      expect(tx.fallEvent.create.mock.calls[0][0].data).toMatchObject({
        camera_alerts_muted: !enabled,
        member_id: null,
        status: 'detected',
        source_type: 'camera',
      });
    },
  );
});

it('rejects changes to an immutable camera event even when the request ID matches', async () => {
  const tx = {
    $queryRaw: jest.fn(),
    camera: {
      findFirst: jest.fn().mockResolvedValue({
        familyId: 'f',
        fallDetectionEnabled: true,
        monitoredMembers: [{}],
      }),
    },
    fallEvent: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'e' }),
    },
  };
  const repo = new FallEventsRepository({
    $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx),
  } as unknown as PrismaService);
  const dto = {
    clientRequestId: 'key',
    confidence: 0.8,
    detectedAt: new Date().toISOString(),
  };
  await repo.reportFromCamera('camera', dto);
  tx.fallEvent.findUnique.mockResolvedValue({
    ...tx.fallEvent.create.mock.calls[0][0].data,
    id: 'e',
  });
  await expect(repo.reportFromCamera('camera', dto)).resolves.toMatchObject({
    outcome: 'reused',
  });
  await expect(
    repo.reportFromCamera('camera', { ...dto, confidence: 0.9 }),
  ).rejects.toThrow(ConflictError);
  expect(tx.fallEvent.create).toHaveBeenCalledTimes(1);
});
