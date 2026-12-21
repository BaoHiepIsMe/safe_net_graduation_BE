import { PrismaService } from '../../infrastructure/database/prisma.service';
import { GeofencesRepository } from './geofences.repository';
import { scheduleData } from './geofence-schedule';

describe('scheduled geofence transitions', () => {
  it.each([
    ['06:59', true, true, []],
    ['07:00', true, true, ['manager']],
    ['17:00', true, true, ['manager']],
    ['17:01', true, true, []],
    ['12:00', false, true, []],
    ['12:00', true, false, []],
  ] as const)(
    'persists arrival at %s, respecting master %s and direction %s',
    async (clock, enabled, notify, recipients) => {
      const recordedAt = new Date('2026-12-15T' + clock + ':00+07:00');
      const tx = {
        $executeRaw: jest.fn(),
        familyMember: {
          findMany: jest.fn().mockResolvedValue([{ userId: 'manager' }]),
        },
        geofenceMember: {
          findMany: jest.fn().mockResolvedValue([
            {
              family_id: 'f',
              member_id: 'm',
              notify_on_enter: notify,
              notify_on_exit: true,
              Geofence: {
                id: 'g',
                name: 'School',
                center_latitude: 10,
                center_longitude: 106,
                radius_meters: 100,
                alerts_enabled: enabled,
                ...scheduleData({
                  type: 'weekdays',
                  days: [1, 2, 3, 4, 5],
                  start: '07:00',
                  end: '17:00',
                  timezone: 'Asia/Ho_Chi_Minh',
                }),
              },
            },
          ]),
        },
        geofenceState: {
          findUnique: jest.fn().mockResolvedValue({
            id: 's',
            is_inside: false,
            last_location_id: 'old',
            last_recorded_at: new Date(recordedAt.getTime() - 60000),
          }),
          update: jest.fn(),
        },
        geofenceEvent: {
          create: jest
            .fn()
            .mockResolvedValue({ id: 'entry', detected_at: recordedAt }),
        },
      };
      const db = {
        $transaction: (work: (db: typeof tx) => Promise<unknown>) => work(tx),
      };
      const repository = new GeofencesRepository(
        db as unknown as PrismaService,
      );
      const transitions = await repository.evaluateCommittedLocation({
        id: 'location',
        userId: 'user',
        latitude: 10,
        longitude: 106,
        recordedAt,
      });
      expect(tx.geofenceState.update).toHaveBeenCalledTimes(1);
      expect(tx.geofenceEvent.create).toHaveBeenCalledTimes(1);
      expect(
        tx.geofenceEvent.create.mock.calls[0][0].data.notificationDueAt,
      ).toEqual(recipients.length ? expect.any(Date) : null);

      expect(transitions).toMatchObject([
        { id: 'entry', eventType: 'enter', recipientUserIds: recipients },
      ]);
    },
  );
});
