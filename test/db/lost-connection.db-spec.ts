import { connect, createServer, type AddressInfo, type Server } from 'node:net';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../src/generated/prisma/client';
import { pgConnection } from '../../src/infrastructure/database/pg-connection';

const SILENCE_MS = 1_000;
const POOL_MAX = 2;

/**
 * Stands between the API and the database. [freeze] is a network that fails
 * without a word: open connections stay open and nothing gets through.
 */
class Network {
  private server!: Server;
  private readonly frozen: (() => void)[] = [];

  async open(databasePort: number): Promise<number> {
    this.server = createServer((client) => {
      const database = connect(databasePort, '127.0.0.1');
      client.on('error', () => database.destroy());
      database.on('error', () => client.destroy());
      client.on('close', () => database.destroy());
      database.on('close', () => client.destroy());
      client.pipe(database).pipe(client);
      this.frozen.push(() => {
        client.unpipe(database);
        database.unpipe(client);
        client.resume();
        database.resume();
      });
    }).listen(0, '127.0.0.1');
    await new Promise((resolve) => this.server.once('listening', resolve));
    return (this.server.address() as AddressInfo).port;
  }

  /** Every connection open now; later ones work. */
  freeze() {
    this.frozen.splice(0).forEach((stop) => stop());
  }

  close() {
    this.server.close();
  }
}

describe('a database that stops answering (real PostgreSQL)', () => {
  const network = new Network();
  let prisma: PrismaClient;

  beforeAll(async () => {
    const port = await network.open(Number(process.env.TEST_PG_PORT));
    prisma = new PrismaClient({
      adapter: new PrismaPg(
        pgConnection(
          `postgresql://supabase_admin:test-only@127.0.0.1:${port}/postgres`,
          POOL_MAX,
          SILENCE_MS,
        ),
      ),
    });
    await prisma.$executeRaw`CREATE TABLE lost_connection (note text)`;
  });
  afterAll(async () => {
    await prisma.$disconnect();
    network.close();
  });

  const pid = async () =>
    (
      await prisma.$queryRaw<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid, pg_sleep(0.05)::text`
    )[0].pid;
  const notes = async () =>
    (
      await prisma.$queryRaw<
        { note: string }[]
      >`SELECT note FROM lost_connection ORDER BY note`
    ).map((row) => row.note);

  // First, so the others also meet connections that were idle this long.
  it('keeps a connection that is only idle', async () => {
    const before = await pid();
    await new Promise((resolve) => setTimeout(resolve, SILENCE_MS * 2));
    expect(await pid()).toBe(before);
  });

  it('serves requests again after every pooled connection died', async () => {
    const before = await Promise.all([pid(), pid()]);
    expect(new Set(before).size).toBe(POOL_MAX);
    network.freeze();

    const lost = await Promise.allSettled([pid(), pid()]);
    expect(lost.map((result) => result.status)).toEqual([
      'rejected',
      'rejected',
    ]);

    const after = await Promise.all([pid(), pid()]);
    expect(after.some((id) => before.includes(id))).toBe(false);
  });

  it('gives up a transaction whose connection died', async () => {
    await expect(
      prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`INSERT INTO lost_connection VALUES ('lost')`;
          network.freeze();
          await tx.$executeRaw`INSERT INTO lost_connection VALUES ('lost too')`;
        },
        { timeout: 10_000 },
      ),
    ).rejects.toThrow();

    // The other pooled connection died too: its next use fails once.
    await Promise.allSettled([pid(), pid()]);
    expect(await notes()).toEqual([]);
  });

  it('never reuses a connection that is still in a timed-out transaction', async () => {
    await expect(
      prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`INSERT INTO lost_connection VALUES ('slow')`;
          await tx.$queryRaw`SELECT pg_sleep(4)::text`;
        },
        { timeout: 10_000 },
      ),
    ).rejects.toThrow();

    // On the old connection these would join its open transaction.
    await prisma.$transaction([
      prisma.$executeRaw`INSERT INTO lost_connection VALUES ('kept 1')`,
      prisma.$executeRaw`INSERT INTO lost_connection VALUES ('kept 2')`,
    ]);
    expect(await notes()).toEqual(['kept 1', 'kept 2']);
  });
});
