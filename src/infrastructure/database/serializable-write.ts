import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from './prisma.service';

// Only retry callbacks consisting of database work. Network effects run after commit.
export async function serializableWrite<T>(
  db: PrismaService,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
  retryKeyCollision = false,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      if (
        attempt >= 2 ||
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        (error.code !== 'P2034' &&
          !(retryKeyCollision && error.code === 'P2002'))
      )
        throw error;
      await new Promise((resolve) =>
        setTimeout(resolve, 10 * 2 ** attempt + Math.floor(Math.random() * 15)),
      );
    }
  }
}
