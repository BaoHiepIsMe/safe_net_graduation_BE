import {
  HttpException,
  Injectable,
  Logger,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../../../generated/prisma/client';
import { ServiceUnavailableError } from '../../../common/errors/app.error';
import { pgConnection } from '../../../infrastructure/database/pg-connection';
import type { AdminActor } from './admin-route.decorator';

export type AdminTx = Prisma.TransactionClient;

/** Codes only: no search terms, no text, no personal values. */
export interface AuditEntry {
  action: string;
  objectType?: string;
  objectRef?: string | null;
  caseRef?: string | null;
  reasonCode?: string | null;
  approverCode?: string | null;
}

/** Few connections, so a busy portal cannot starve the app's API. */
const ADMIN_POOL_MAX = 3;

/**
 * The portal's only way to the database. Every read and write runs as the
 * restricted `safenet_admin` role and shares its transaction with the audit
 * row: if the audit cannot be written, nothing is read or changed.
 */
@Injectable()
export class AdminDb implements OnApplicationShutdown {
  private readonly logger = new Logger(AdminDb.name);
  private connection?: PrismaClient;

  constructor(private readonly config: ConfigService) {}

  async onApplicationShutdown() {
    await this.connection?.$disconnect();
  }

  /**
   * For signing in and for background jobs, which act for no staff member.
   * It is not restricted: never use it to answer a portal request.
   */
  get system(): PrismaClient {
    return (this.connection ??= new PrismaClient({
      transactionOptions: { maxWait: 5_000, timeout: 10_000 },
      adapter: new PrismaPg(
        pgConnection(
          this.config.get<string>('admin.databaseUrl'),
          ADMIN_POOL_MAX,
        ),
      ),
    }));
  }

  /** [work] and its audit row, or neither. */
  async run<T>(
    actor: AdminActor,
    entry: AuditEntry | ((result: T) => AuditEntry),
    work: (tx: AdminTx) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.system.$transaction(async (tx) => {
        await actAs(tx, actor);
        const result = await work(tx);
        await writeAudit(
          tx,
          actor,
          typeof entry === 'function' ? entry(result) : entry,
          'ok',
        );
        return result;
      });
    } catch (error) {
      if (typeof entry !== 'function') {
        await this.recordFailure(actor, entry, error);
      } else {
        await this.recordFailure(actor, { action: 'request' }, error);
      }
      throw error;
    }
  }

  /** Records a refusal or failure; throws when even that is impossible. */
  async recordFailure(actor: AdminActor, entry: AuditEntry, error: unknown) {
    const status = error instanceof HttpException ? error.getStatus() : 500;
    try {
      await this.system.$transaction(async (tx) => {
        await actAs(tx, actor);
        await writeAudit(
          tx,
          actor,
          entry,
          status === 403 || status === 404 ? 'denied' : 'failed',
        );
      });
    } catch {
      this.logger.error('An admin audit row could not be written');
      throw new ServiceUnavailableError();
    }
  }

  /** An event of the sign-in itself, before (or without) an actor. */
  async recordSystem(
    entry: AuditEntry & { staff?: { id: string; code: string; role: string } },
    result: 'ok' | 'denied' | 'failed',
    correlationId: string | null = null,
    tx: AdminTx = this.system,
  ) {
    const staff = entry.staff;
    await writeAudit(
      tx,
      staff
        ? {
            staffId: staff.id,
            code: staff.code,
            role: staff.role,
            correlationId,
          }
        : { staffId: null, code: null, role: null, correlationId },
      entry,
      result,
    );
  }
}

async function actAs(tx: AdminTx, actor: AdminActor) {
  await tx.$executeRaw`
    SELECT set_config('role', 'safenet_admin', true),
           set_config('statement_timeout', '8000', true),
           set_config('admin.staff_id', ${actor.staffId}, true),
           set_config('admin.staff_role', ${actor.role}, true)`;
}

async function writeAudit(
  tx: AdminTx,
  actor: {
    staffId: string | null;
    code: string | null;
    role: string | null;
    correlationId: string | null;
  },
  entry: AuditEntry,
  result: 'ok' | 'denied' | 'failed',
) {
  await tx.$executeRaw`
    INSERT INTO admin.audit_logs (
      staff_id, staff_code, staff_role, action, object_type, object_ref,
      case_ref, reason_code, approver_code, correlation_id, result
    ) VALUES (
      ${actor.staffId}::uuid, ${actor.code}, ${actor.role}, ${entry.action},
      ${entry.objectType ?? null}, ${entry.objectRef ?? null},
      ${entry.caseRef ?? null}, ${entry.reasonCode ?? null},
      ${entry.approverCode ?? null}, ${actor.correlationId}, ${result}
    )`;
}
