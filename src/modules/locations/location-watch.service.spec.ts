import { PrismaService } from '../../infrastructure/database/prisma.service';
import { FirebaseService } from '../../infrastructure/firebase/firebase.service';
import {
  LOCATION_WATCH_EVENT,
  LOCATION_WATCH_LEASE_MS,
  LocationWatchService,
} from './location-watch.service';
import { LocationsRepository } from './locations.repository';

const VIEWER_ID = '11111111-1111-4111-8111-111111111111';
const TARGET_ID = '22222222-2222-4222-8222-222222222222';
const FAMILY_ID = '33333333-3333-4333-8333-333333333333';
const DEVICE_ID = '44444444-4444-4444-8444-444444444444';

function setup() {
  const prisma = {
    familyMember: {
      findFirst: jest.fn().mockResolvedValue({ id: 'member-viewer' }),
    },
    device: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: DEVICE_ID, fcmToken: 'android-fcm-token' }),
    },
  };
  const locationsRepository = {
    findFamilyCurrentLocations: jest
      .fn()
      .mockResolvedValue([{ user_id: VIEWER_ID }, { user_id: TARGET_ID }]),
  };
  const firebase = {
    sendDataMessage: jest.fn().mockResolvedValue({ status: 'success' }),
  };
  const service = new LocationWatchService(
    prisma as unknown as PrismaService,
    locationsRepository as unknown as LocationsRepository,
    firebase as unknown as FirebaseService,
  );
  return { prisma, locationsRepository, firebase, service };
}

describe('LocationWatchService', () => {
  it('denies non-members and avoids signaling targets', async () => {
    const { prisma, service } = setup();
    prisma.familyMember.findFirst.mockResolvedValueOnce(null);
    const emitToUser = jest.fn();
    const res = await service.startWatch('sock-1', VIEWER_ID, FAMILY_ID, {
      emitToUser,
      isUserOnline: () => true,
    });
    expect(res).toEqual({ allowed: false, targetCount: 0 });
    expect(emitToUser).not.toHaveBeenCalled();
    service.onModuleDestroy();
  });

  it('signals online targets over socket and sends throttled silent push when offline', async () => {
    const { firebase, service } = setup();
    const emitToUser = jest.fn();

    await service.startWatch(
      'sock-1',
      VIEWER_ID,
      FAMILY_ID,
      { emitToUser, isUserOnline: () => false },
      1000,
    );
    expect(emitToUser).toHaveBeenCalledWith(
      TARGET_ID,
      LOCATION_WATCH_EVENT,
      expect.objectContaining({ active: true }),
    );
    expect(firebase.sendDataMessage).toHaveBeenCalledTimes(1);
    expect(firebase.sendDataMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        token: 'android-fcm-token',
        data: expect.objectContaining({ type: 'location_watch' }),
      }),
    );

    // Within 45s cooldown: does not resend FCM push
    await service.startWatch(
      'sock-1',
      VIEWER_ID,
      FAMILY_ID,
      { emitToUser, isUserOnline: () => false },
      20_000,
    );
    expect(firebase.sendDataMessage).toHaveBeenCalledTimes(1);
    service.onModuleDestroy();
  });

  it('ref-counts multiple watchers and cools down only when last watcher stops or expires', async () => {
    const { service } = setup();
    const emitToUser = jest.fn();

    await service.startWatch(
      'sock-1',
      VIEWER_ID,
      FAMILY_ID,
      { emitToUser, isUserOnline: () => true },
      1000,
    );
    await service.startWatch(
      'sock-2',
      VIEWER_ID,
      FAMILY_ID,
      { emitToUser, isUserOnline: () => true },
      1000,
    );

    emitToUser.mockClear();
    service.stopWatch('sock-1', FAMILY_ID, emitToUser);
    expect(emitToUser).not.toHaveBeenCalledWith(
      TARGET_ID,
      LOCATION_WATCH_EVENT,
      { active: false },
    );

    service.expireStaleLeases(emitToUser, 1000 + LOCATION_WATCH_LEASE_MS + 1);
    expect(emitToUser).toHaveBeenCalledWith(TARGET_ID, LOCATION_WATCH_EVENT, {
      active: false,
    });
    service.onModuleDestroy();
  });
});
