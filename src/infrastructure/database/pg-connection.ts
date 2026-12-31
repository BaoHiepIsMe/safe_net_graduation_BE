import type { ClientBase, PoolConfig } from 'pg';

/** Longest wait for a connection, new or shared. As long as Prisma's maxWait. */
const CONNECT_TIMEOUT_MS = 10_000;
/** Longest silence of the database while a statement runs. */
export const SILENCE_TIMEOUT_MS = 30_000;

/** The parts of a pg client that its types leave out. */
interface ConnectedClient extends ClientBase {
  /** False while a statement runs. */
  readyForQuery: boolean;
  connection: { stream: import('node:net').Socket };
}

/**
 * How to connect so that a lost network cannot block the API. By default pg
 * waits forever for an answer: a few connections that died unnoticed keep the
 * whole pool busy until a restart.
 */
export function pgConnection(
  connectionString: string | undefined,
  max: number,
  silenceTimeoutMs = SILENCE_TIMEOUT_MS,
): PoolConfig {
  return {
    connectionString,
    max,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    onConnect: (client) => closeWhenSilent(client, silenceTimeoutMs),
  };
}

/**
 * Not pg's `query_timeout`: that gives up on the statement but returns the
 * connection to the pool, possibly inside its open transaction. Closing it
 * makes the database roll back and the pool open a new one.
 */
function closeWhenSilent(client: ClientBase, silenceTimeoutMs: number): void {
  const { stream } = (client as ConnectedClient).connection;
  stream.setTimeout(silenceTimeoutMs);
  // Not the callback of setTimeout: that runs once, even if only idle then.
  stream.on('timeout', () => {
    if (!(client as ConnectedClient).readyForQuery) {
      stream.destroy(new Error('Database did not answer in time'));
    }
  });
}
