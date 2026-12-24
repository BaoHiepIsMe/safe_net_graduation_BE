import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GeofencesRepository } from './geofences.repository';

it('preserves transitions on rename and alert changes, resetting only removed members or changed geometry', async () => {
  const tx = {
    $queryRaw: jest.fn(),
    geofence: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'g',
        center_latitude: '10.00',
        center_longitude: 106,
        radius_meters: 100,
        is_active: true,
      }),
      update: jest.fn(),
      findUniqueOrThrow: jest.fn(),
    },
    familyMember: { findMany: jest.fn().mockResolvedValue([{ id: 'keep' }]) },
    geofenceMember: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { member_id: 'keep', notify_on_enter: true, notify_on_exit: true },
          { member_id: 'remove' },
        ]),
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
    },
    geofenceState: { deleteMany: jest.fn() },
  };
  const repo = new GeofencesRepository({
    $transaction: (fn: (client: typeof tx) => unknown) => fn(tx),
  } as never);
  await repo.update('f', 'g', {
    name: 'New',
    centerLatitude: 10,
    centerLongitude: 106,
    radiusMeters: 100,
    isActive: true,
  });
  expect(tx.geofenceState.deleteMany).not.toHaveBeenCalled();
  await repo.replaceMembers('f', 'g', {
    members: [{ memberId: 'keep', notifyOnEnter: false, notifyOnExit: true }],
  });
  expect(tx.geofenceMember.updateMany).toHaveBeenCalledTimes(1);
  expect(tx.geofenceState.deleteMany).toHaveBeenCalledWith({
    where: { geofence_id: 'g', member_id: { in: ['remove'] } },
  });
  await repo.update('f', 'g', { radiusMeters: 120 });
  expect(tx.geofenceState.deleteMany).toHaveBeenLastCalledWith({
    where: { geofence_id: 'g' },
  });
});

describe('GeofencesRepository integrity architecture', () => {
  const source = readFileSync(
    join(__dirname, 'geofences.repository.ts'),
    'utf8',
  );

  it('uses Prisma transactions for atomic create, assignment replacement, and transitions', () => {
    expect(source.match(/\$transaction/g)?.length).toBeGreaterThanOrEqual(3);
    expect(source).toContain('TransactionIsolationLevel.Serializable');
  });

  it('serializes cross-instance transition evaluation with a durable database lock', () => {
    expect(source).toContain('pg_advisory_xact_lock');
    expect(source).toContain('hashtextextended(${lockKey}, 0)');
    expect(source).toContain('geofenceState.findUnique');
  });

  it('uses parameterized Prisma SQL rather than unsafe interpolation', () => {
    expect(source).toContain('Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock');
    expect(source).toContain('await tx.$executeRaw');
    expect(source).not.toContain('$queryRawUnsafe');
    expect(source).not.toContain('$executeRawUnsafe');
  });

  it('evaluates active accepted assignments of any member, ignoring their sharing switches', () => {
    expect(source).toContain("status: 'accepted'");
    expect(source).not.toContain('effectiveCareRecipientWhere');
    expect(source).not.toContain('locationSharingEnabled: true');
    expect(source).toContain("family: { status: 'active' }");
    expect(source).toContain('is_active: true');
  });

  it('sends realtime transitions privately to the care managers of the member', () => {
    expect(source).toContain('recipientUserIds');
    expect(source).toMatch(
      /findCareManagerUserIds\(\s*tx,\s*assignment\.family_id/,
    );
    expect(source).toContain('alertsOnly: true');
    expect(source).not.toContain('emitToFamily');
  });

  it('persists state and event together with stable source location provenance', () => {
    expect(source).toContain('geofenceState.update');
    expect(source).toContain('geofenceEvent.create');
    expect(source).toContain('location_id: location.id');
  });

  it('uses bounded family-scoped event history with privacy filters', () => {
    expect(source).toContain('family_id: familyId');
    expect(source).toContain('take: query.limit + 1');
    expect(source).toContain('detected_at');
  });
});
