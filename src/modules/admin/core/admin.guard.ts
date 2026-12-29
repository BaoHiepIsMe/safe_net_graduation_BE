import { randomUUID } from 'node:crypto';
import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { ErrorCode } from '../../../common/constants/error-codes';
import { ADMIN_ROUTE_KEY } from '../../../common/constants/route-metadata';
import {
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from '../../../common/errors/app.error';
import { secretMatches } from '../../../common/utils/secret-compare.util';
import { BACKGROUND_HEADER, CSRF_HEADER } from '../auth/admin-auth.constants';
import { AdminAuthService } from '../auth/admin-auth.service';
import { cookieName, readCookie } from '../auth/admin-cookie';
import type { SessionRow } from '../auth/admin-sessions.repository';
import { AdminDb } from './admin-db.service';
import { isAllowed } from './admin-permissions';
import { type AdminActor, type AdminRouteRule } from './admin-route.decorator';

export type AdminRequest = Request & {
  requestId: string;
  adminActor?: AdminActor;
  adminSession?: SessionRow;
};

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Global: decides every request to an `admin` controller, and refuses one
 * whose route forgot to say who may call it. App tokens mean nothing here,
 * as the portal's cookie means nothing to the app's API.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly config: ConfigService,
    private readonly auth: AdminAuthService,
    private readonly db: AdminDb,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.getAllAndOverride<AdminRouteRule | undefined>(
      ADMIN_ROUTE_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!rule) {
      if (isAdminController(context.getClass())) throw new ForbiddenError();
      return true;
    }
    if (this.config.get<boolean>('admin.enabled') !== true) {
      throw new NotFoundError();
    }
    const http = context.switchToHttp();
    const request = http.getRequest<AdminRequest>();
    http.getResponse<Response>().setHeader('Cache-Control', 'no-store');
    // Ours, not the caller's header: it ends up in the audit.
    request.requestId = randomUUID();

    const writes = !READ_METHODS.has(request.method);
    if (writes) this.requireOwnOrigin(request);

    const token = readCookie(
      request,
      cookieName(this.config.get<string>('nodeEnv') === 'production'),
    );
    const session = token
      ? await this.auth.resolve(
          token,
          request.headers[BACKGROUND_HEADER] === '1',
        )
      : null;
    if (rule.stage === 'open') {
      request.adminSession = session ?? undefined;
      return true;
    }
    if (!session) {
      throw new UnauthorizedError(
        'Phiên quản trị đã kết thúc. Hãy đăng nhập lại',
        ErrorCode.ADMIN_SESSION_EXPIRED,
      );
    }
    if (rule.stage === 'active' && session.stage !== 'active') {
      throw new UnauthorizedError(
        'Hãy hoàn tất xác thực hai bước',
        ErrorCode.ADMIN_MFA_REQUIRED,
      );
    }
    if (
      writes &&
      !secretMatches(request.header(CSRF_HEADER), this.auth.csrfToken(session))
    ) {
      this.untrusted();
    }
    const actor = this.auth.actor(session, request.requestId);
    request.adminSession = session;
    request.adminActor = actor;
    if (rule.stage === 'mfa') {
      if (session.stage !== 'mfa') throw new ForbiddenError();
      return true;
    }

    if (rule.permission && !isAllowed(session.role, rule.permission)) {
      const refusal = new ForbiddenError();
      await this.db.recordFailure(actor, { action: rule.permission }, refusal);
      throw refusal;
    }
    if (rule.stepUp && !this.auth.isSteppedUp(session)) {
      throw new ForbiddenError(
        'Hãy nhập lại mã xác thực để tiếp tục',
        ErrorCode.ADMIN_STEP_UP_REQUIRED,
      );
    }
    return true;
  }

  /** The cookie is sent by the browser on its own: only our page may use it. */
  private requireOwnOrigin(request: Request) {
    const allowed = this.config.get<string[]>('admin.webOrigins') ?? [];
    if (!allowed.includes(request.headers.origin ?? '')) this.untrusted();
  }

  private untrusted(): never {
    throw new ForbiddenError(
      'Yêu cầu không đến từ trang quản trị',
      ErrorCode.ADMIN_REQUEST_UNTRUSTED,
    );
  }
}

function isAdminController(controller: object) {
  const path: unknown = Reflect.getMetadata('path', controller);
  return [path].flat().some((item) => /^\/?admin(\/|$)/.test(String(item)));
}
