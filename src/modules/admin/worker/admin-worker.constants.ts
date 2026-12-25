export const WORKER_INTERVAL_MS = 60_000;

export const MAIL_BATCH_SIZE = 20;
export const MAIL_LEASE_MS = 5 * 60_000;
export const MAIL_MAX_ATTEMPTS = 5;
export const MAIL_PER_DAY = 100;

/** Starting values for a trial; the final ones need the owner's approval. */
export const RETENTION_DAYS = {
  sessions: 30,
  mail: 30,
  closedTickets: 365,
  audit: 365,
} as const;
