export function totp(secret: string, at?: number): string;
export function startFakeGoTrue(
  databaseUrl: string,
  options?: { port?: number },
): Promise<unknown>;
