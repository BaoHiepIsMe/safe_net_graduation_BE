import { HttpStatus } from '@nestjs/common';
import { ErrorCode } from '../../../common/constants/error-codes';
import { AppError } from '../../../common/errors/app.error';
import type { AdminTx } from './admin-db.service';
import type { AdminActor } from './admin-route.decorator';

/** Counted from the audit, so a refused attempt uses up the quota too. */
export async function requireQuota(
  tx: AdminTx,
  actor: AdminActor,
  action: string,
  limit: number,
  period: string,
) {
  const [{ used }] = await tx.$queryRaw<{ used: number }[]>`
    SELECT count(*)::int AS used FROM admin.audit_logs
    WHERE staff_id = ${actor.staffId}::uuid AND action = ${action}
      AND at > now() - ${period}::interval`;
  if (used >= limit) {
    throw new AppError(
      ErrorCode.RATE_LIMIT_EXCEEDED,
      'Bạn đã dùng hết hạn mức cho thao tác này. Hãy thử lại sau',
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
