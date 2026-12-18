import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { NOTIFICATION_TRANSACTION_RETRY_LIMIT } from './notifications.constants';
import { NotificationsRepository } from './notifications.repository';

const FALL_ID = '11111111-1111-4111-8111-111111111111';
const FAMILY_ID = '22222222-2222-4222-8222-222222222222';
const MEMBER_ID = '33333333-3333-4333-8333-333333333333';
const ELDER_ID = '44444444-4444-4444-8444-444444444444';
const MANAGER_ID = '55555555-5555-4555-8555-555555555555';
const DEVICE_ID = '66666666-6666-4666-8666-666666666666';

describe('NotificationsRepository.createFromFallEvent', () => {
  function setup(overrides: { event?: unknown; existing?: unknown } = {}) {
    const event =
      'event' in overrides
        ? overrides.event
        : {
            id: FALL_ID,
            family_id: FAMILY_ID,
            member_id: MEMBER_ID,
            detected_at: new Date('2026-12-03T01:00:00.000Z'),
            FamilyMember: {
              userId: ELDER_ID,
              displayName: 'Bà Lan',
              profile: { fullName: null },
            },
          };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      fallEvent: { findFirst: jest.fn().mockResolvedValue(event) },
      familyMember: {
        findMany: jest
          .fn()
          // Care managers, then the recipients with their devices.
          .mockResolvedValueOnce([
            {
              userId: MANAGER_ID,
              isHired: false,
              careScopes: [],
              family: { ownerUserId: MANAGER_ID },
            },
          ])
          .mockResolvedValueOnce([
            {
              userId: MANAGER_ID,
              profile: {
                UserSetting: { pushNotificationsEnabled: true },
                Device: [{ id: DEVICE_ID }],
              },
            },
          ]),
      },
      notification: {
        findUnique: jest.fn().mockResolvedValue(overrides.existing ?? null),
        create: jest.fn().mockResolvedValue({ id: 'n-1' }),
      },
      notificationDelivery: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const prisma = {
      $transaction: jest.fn(
        (
          work: (client: unknown) => unknown,
          _options?: unknown,
        ): Promise<unknown> => Promise.resolve(work(tx)),
      ),
    };
    return {
      prisma,
      tx,
      repository: new NotificationsRepository(
        prisma as unknown as PrismaService,
      ),
    };
  }

  it('alerts the care managers of an open fall and queues their push', async () => {
    const { tx, repository } = setup();
    await expect(repository.createFromFallEvent(FALL_ID)).resolves.toEqual([
      { notification: { id: 'n-1' }, recipientUserId: MANAGER_ID },
    ]);
    expect(tx.fallEvent.findFirst.mock.calls[0][0].where).toMatchObject({
      id: FALL_ID,
      status: 'detected',
      Family: { status: 'active' },
      OR: [
        {
          source_type: 'camera',
          camera_alerts_muted: false,
          Camera: { familyAlertsEnabled: true },
          OR: [{ member_id: null }, { FamilyMember: { status: 'accepted' } }],
        },
        {
          source_type: { not: 'camera' },
          FamilyMember: { status: 'accepted' },
        },
      ],
    });
    expect(tx.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          recipient_user_id: MANAGER_ID,
          notification_type: 'fall_detected',
          related_table: 'fall_event',
          related_id: FALL_ID,
          metadata: {
            fallEventId: FALL_ID,
            memberId: MEMBER_ID,
            occurredAt: '2026-12-03T01:00:00.000Z',
          },
        }),
      }),
    );
    expect(tx.notificationDelivery.createMany).toHaveBeenCalledWith({
      data: [{ notificationId: 'n-1', deviceId: DEVICE_ID }],
      skipDuplicates: true,
    });
  });

  it('alerts the managers of everyone a camera watches when it cannot tell who fell', async () => {
    const OTHER_MANAGER = '77777777-7777-4777-8777-777777777777';
    const { tx, repository } = setup({
      event: {
        id: FALL_ID,
        family_id: FAMILY_ID,
        member_id: null,
        camera_id: 'cam-1',
        source_type: 'camera',
        detected_at: new Date('2026-12-03T01:00:00.000Z'),
        FamilyMember: null,
        Camera: {
          name: 'Phòng khách',
          monitoredMembers: [
            { memberId: MEMBER_ID, member: { userId: ELDER_ID } },
            { memberId: 'm-2', member: { userId: 'u-2' } },
          ],
        },
      },
    });
    tx.familyMember.findMany = jest
      .fn()
      // Managers of each watched member, then the recipients.
      .mockResolvedValueOnce([
        {
          userId: MANAGER_ID,
          isHired: false,
          careScopes: [],
          family: { ownerUserId: MANAGER_ID },
        },
      ])
      .mockResolvedValueOnce([
        {
          userId: OTHER_MANAGER,
          isHired: false,
          careScopes: [],
          family: { ownerUserId: MANAGER_ID },
        },
      ])
      .mockResolvedValueOnce([
        {
          userId: MANAGER_ID,
          profile: { UserSetting: null, Device: [] },
        },
        {
          userId: OTHER_MANAGER,
          profile: { UserSetting: null, Device: [] },
        },
      ]);
    await expect(repository.createFromFallEvent(FALL_ID)).resolves.toHaveLength(
      2,
    );
    expect(tx.familyMember.findMany.mock.calls[2][0].where.userId).toEqual({
      in: [MANAGER_ID, OTHER_MANAGER],
    });
    expect(tx.notification.create.mock.calls[0][0].data).toMatchObject({
      sender_user_id: null,
      message:
        'Camera Phòng khách thấy có người có thể vừa bị té ngã. Hãy kiểm tra ngay.',
      metadata: { fallEventId: FALL_ID, memberId: null, cameraId: 'cam-1' },
    });
  });

  it('keeps camera alerts anonymous in both languages even with one monitored member', async () => {
    const { tx, repository } = setup({
      event: {
        id: FALL_ID,
        family_id: FAMILY_ID,
        member_id: MEMBER_ID,
        source_type: 'camera',
        camera_id: 'cam-1',
        detected_at: new Date(),
        FamilyMember: { userId: ELDER_ID, displayName: 'Bà Lan' },
        Camera: { name: 'Phòng khách' },
      },
    });
    tx.familyMember.findMany.mockReset().mockResolvedValue(
      ['en', 'vi'].map((language) => ({
        userId: language,
        profile: { UserSetting: { language }, Device: [] },
      })),
    );
    await repository.createFromFallEvent(FALL_ID);
    expect(tx.notification.create.mock.calls[0][0].data.message).toBe(
      'Camera Phòng khách detected a possible fall. Check now.',
    );
    expect(tx.notification.create.mock.calls[1][0].data.message).toBe(
      'Camera Phòng khách thấy có người có thể vừa bị té ngã. Hãy kiểm tra ngay.',
    );
  });

  it('uses each manager’s language for the same fall, defaulting to Vietnamese', async () => {
    const { tx, repository } = setup();
    const profiles = ['en', null].map((language, index) => ({
      userId: String(index),
      profile: { UserSetting: language ? { language } : null, Device: [] },
    }));
    tx.familyMember.findMany.mockReset().mockResolvedValue(profiles);
    await repository.createFromFallEvent(FALL_ID);
    expect(tx.notification.create.mock.calls[0][0].data).toMatchObject({
      title: 'Fall detected',
      message:
        'Bà Lan may have fallen and could not send an SOS. Contact them now.',
    });
    expect(tx.notification.create.mock.calls[1][0].data).toMatchObject({
      title: 'Phát hiện té ngã',
      message: expect.stringContaining('Bà Lan có thể vừa bị té ngã'),
    });
  });

  it('does nothing for a fall that is handled, not open or not a care recipient', async () => {
    const { tx, repository } = setup({ event: null });
    await expect(repository.createFromFallEvent(FALL_ID)).resolves.toEqual([]);
    expect(tx.notification.create).not.toHaveBeenCalled();
  });

  it('repairs just the missing manager after a failed write, then creates nothing', async () => {
    const { repository, tx } = setup();
    const saved = new Set([MANAGER_ID]);
    const profile = { UserSetting: null, Device: [] };
    const users = [MANAGER_ID, 'other'];
    tx.familyMember.findMany
      .mockReset()
      .mockResolvedValue(users.map((userId) => ({ userId, profile })));
    tx.notification.findUnique.mockImplementation(({ where }) =>
      Promise.resolve(
        saved.has(
          where.recipient_user_id_related_table_related_id.recipient_user_id,
        )
          ? { id: 'saved' }
          : null,
      ),
    );
    tx.notification.create
      .mockRejectedValueOnce(new Error('write failed'))
      .mockImplementation(({ data }) => {
        saved.add(data.recipient_user_id);
        return Promise.resolve({ id: 'new' });
      });
    await expect(repository.createFromFallEvent(FALL_ID)).rejects.toThrow(
      'write failed',
    );
    expect(await repository.createFromFallEvent(FALL_ID)).toEqual([
      { notification: { id: 'new' }, recipientUserId: 'other' },
    ]);
    expect(await repository.createFromFallEvent(FALL_ID)).toEqual([]);
  });

  it('never notifies the same manager twice for one fall', async () => {
    const { tx, repository } = setup({ existing: { id: 'old' } });
    await expect(repository.createFromFallEvent(FALL_ID)).resolves.toEqual([]);
    expect(tx.notification.create).not.toHaveBeenCalled();
  });

  describe('serialization conflicts', () => {
    const conflict = () =>
      new Prisma.PrismaClientKnownRequestError('serialization failure', {
        code: 'P2034',
        clientVersion: 'test',
      });

    it('retries a serialization failure instead of losing the alert', async () => {
      const { prisma, tx, repository } = setup();
      prisma.$transaction.mockRejectedValueOnce(conflict());
      await expect(repository.createFromFallEvent(FALL_ID)).resolves.toEqual([
        { notification: { id: 'n-1' }, recipientUserId: MANAGER_ID },
      ]);
      expect(prisma.$transaction).toHaveBeenCalledTimes(2);
      expect(prisma.$transaction.mock.calls[1][1]).toEqual({
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
      expect(tx.notification.create).toHaveBeenCalledTimes(1);
    });

    it('gives up after the retry limit', async () => {
      const { prisma, repository } = setup();
      for (let i = 0; i < NOTIFICATION_TRANSACTION_RETRY_LIMIT; i++) {
        prisma.$transaction.mockRejectedValueOnce(conflict());
      }
      await expect(repository.createFromFallEvent(FALL_ID)).rejects.toThrow(
        'serialization failure',
      );
      expect(prisma.$transaction).toHaveBeenCalledTimes(
        NOTIFICATION_TRANSACTION_RETRY_LIMIT,
      );
    });

    it('does not retry other errors', async () => {
      const { prisma, repository } = setup();
      prisma.$transaction.mockRejectedValueOnce(new Error('db down'));
      await expect(repository.createFromFallEvent(FALL_ID)).rejects.toThrow(
        'db down',
      );
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });
  });
});
