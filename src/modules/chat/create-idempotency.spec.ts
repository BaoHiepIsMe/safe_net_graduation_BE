import { ChatRepository } from './chat.repository';
import { CamerasRepository } from '../cameras/cameras.repository';
import { GeofencesRepository } from '../geofences/geofences.repository';

const key = '11111111-1111-4111-8111-111111111111';
const actor = '22222222-2222-4222-8222-222222222222';
const family = '33333333-3333-4333-8333-333333333333';

describe.each(['group', 'camera', 'zone'])(
  '%s create request idempotency',
  (kind) => {
    function fixture() {
      let stored: any = null;
      let writes = 0;
      const entity: any = {
        findUnique: jest.fn(() => Promise.resolve(stored)),
        create: jest.fn(({ data }: any) => {
          writes++;
          stored = { ...data, id: key };
          return Promise.resolve(stored);
        }),
      };
      const tx: any = {
        $queryRaw: jest.fn(),
        familyMember: {
          findFirst: jest.fn().mockResolvedValue({ id: actor }),
          findMany: jest.fn().mockResolvedValue([{ id: key, userId: key }]),
          count: jest.fn().mockResolvedValue(1),
        },
        conversation: entity,
        camera: entity,
        geofence: entity,
      };
      const db: any = { $transaction: jest.fn((work: any) => work(tx)) };
      const repository: any =
        kind === 'group'
          ? new ChatRepository(db)
          : kind === 'camera'
            ? new CamerasRepository(db)
            : new GeofencesRepository(db);
      if (kind === 'group')
        jest.spyOn(repository, 'getAccess').mockResolvedValue({});
      const dto: any =
        kind === 'group'
          ? { clientRequestId: key, title: 'Group', memberIds: [key] }
          : kind === 'camera'
            ? { clientRequestId: key, name: 'Camera', vendor: 'generic' }
            : {
                clientRequestId: key,
                name: 'Zone',
                members: [],
                centerLatitude: 1,
                centerLongitude: 2,
                radiusMeters: 100,
              };
      const run = (value = dto) =>
        kind === 'group'
          ? repository.createGroup(actor, family, value)
          : kind === 'camera'
            ? repository.create(actor, family, value)
            : repository.createWithMembers(family, actor, value);
      return { db, tx, entity, dto, run, writes: () => writes };
    }
    it('replays a lost ACK as the same resource under a serializable transaction', async () => {
      const f = fixture();
      const first = await f.run();
      const replay = await f.run();
      expect(replay).toEqual(first);
      expect(f.writes()).toBe(1);
      expect(f.db.$transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: 'Serializable',
      });
      expect(f.tx.$queryRaw).toHaveBeenCalled();
    });
    it('rejects a changed payload for the same key without another create', async () => {
      const f = fixture();
      await f.run();
      await expect(
        f.run({
          ...f.dto,
          ...(kind === 'group' ? { title: 'Changed' } : { name: 'Changed' }),
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(f.writes()).toBe(1);
    });
  },
);
