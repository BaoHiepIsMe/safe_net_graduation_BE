import type { Prisma } from '../../generated/prisma/client';

/** The session that holds the account, else the one that ended last. */
export const LATEST_ACCOUNT_SESSION: Prisma.AccountSessionOrderByWithRelationInput[] =
  [{ endedAt: { sort: 'desc', nulls: 'first' } }, { startedAt: 'desc' }];
