import {
  applyDecorators,
  createParamDecorator,
  type ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import { ApiCookieAuth } from '@nestjs/swagger';
import { ADMIN_ROUTE_KEY } from '../../../common/constants/route-metadata';
import { ApiStandardErrors } from '../../../common/swagger/api-docs';
import type { AdminPermission, AdminRole } from './admin-permissions';

export interface AdminRouteRule {
  /**
   * 'open': before signing in. 'mfa': password checked, second factor still
   * missing. 'active': fully signed in.
   */
  stage: 'open' | 'mfa' | 'active';
  permission?: AdminPermission;
  /** Needs a second factor entered in the last few minutes. */
  stepUp?: boolean;
}

/** Who is acting, from the server's own session: never from the request. */
export interface AdminActor {
  staffId: string;
  code: string;
  displayName: string;
  role: AdminRole;
  sessionId: string;
  correlationId: string | null;
}

/** A route for signed-in staff holding [permission]. */
export const AdminRoute = (
  permission: AdminPermission,
  options: { stepUp?: boolean } = {},
) => adminRule({ stage: 'active', permission, ...options });

/** A route any signed-in staff member may use, for their own account. */
export const AdminSelfRoute = (options: { stepUp?: boolean } = {}) =>
  adminRule({ stage: 'active', ...options });

/** A sign-in step. */
export const AdminSignInRoute = (stage: 'open' | 'mfa') => adminRule({ stage });

function adminRule(rule: AdminRouteRule) {
  return applyDecorators(
    SetMetadata(ADMIN_ROUTE_KEY, rule),
    ApiCookieAuth('admin-session'),
    ApiStandardErrors(400, 401, 403, 404, 409, 422, 429, 500, 503),
  );
}

export const Actor = createParamDecorator(
  (_: unknown, context: ExecutionContext) =>
    context.switchToHttp().getRequest<{ adminActor: AdminActor }>().adminActor,
);
