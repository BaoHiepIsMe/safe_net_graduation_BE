import { GeofencesRepository } from './geofences.repository';

it('concurrent replacements leave one complete selection, never the union', async () => {
  const ids = new Set(['original']);
  let tail = Promise.resolve();
  const db = {
    async $transaction(fn: (tx: unknown) => Promise<unknown>) {
      let release: (() => void) | undefined;
      const tx = {
        $queryRaw: async (sql: { text: string; values: string[] }) => {
          expect(sql.text).toContain('pg_advisory_xact_lock');
          expect(sql.values).toContain('zone-members:g');
          const previous = tail;
          tail = new Promise<void>((resolve) => {
            release = resolve;
          });
          await previous;
          return [];
        },
        geofence: {
          findFirst: () => ({ id: 'g' }),
          findUniqueOrThrow: () => ({ id: 'g' }),
        },
        familyMember: { findMany: () => [{ id: 'a' }, { id: 'b' }] },
        geofenceState: { deleteMany: () => ({ count: 0 }) },
        geofenceMember: {
          findMany: () =>
            Array.from(ids, (member_id) => ({
              member_id,
              notify_on_enter: true,
              notify_on_exit: true,
            })),
          deleteMany: ({
            where,
          }: {
            where: { member_id: { in: string[] } };
          }) => {
            for (const id of where.member_id.in) ids.delete(id);
          },
          createMany: ({ data }: { data: { member_id: string }[] }) => {
            for (const row of data) ids.add(row.member_id);
          },
        },
      };
      try {
        return await fn(tx);
      } finally {
        release?.();
      }
    },
  };
  const repo = new GeofencesRepository(db as never);
  await Promise.all(
    ['a', 'b'].map((memberId) =>
      repo.replaceMembers('f', 'g', {
        members: [{ memberId, notifyOnEnter: true, notifyOnExit: true }],
      }),
    ),
  );
  expect([...ids]).toEqual(['b']);
});
