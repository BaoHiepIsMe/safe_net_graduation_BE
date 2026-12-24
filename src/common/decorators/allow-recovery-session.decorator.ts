import { SetMetadata } from '@nestjs/common';

export const ALLOW_RECOVERY_SESSION_KEY = 'allowRecoverySession';

/**
 * Also accepts a session opened by an e-mailed link or code, although another
 * device holds the account: setting a new password needs no more than that.
 */
export const AllowRecoverySession = () =>
  SetMetadata(ALLOW_RECOVERY_SESSION_KEY, true);
