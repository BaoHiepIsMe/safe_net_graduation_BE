import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { ErrorCode } from '../../common/constants/error-codes';
import { ServiceCountersService } from './service-counters.service';

/** The areas the health page tells apart; the rest counts as `api`. */
const AREAS: [RegExp, string][] = [
  [/^\/(health|admin|internal\/media)(\/|$)/, ''],
  [/^\/auth(\/|$)/, 'auth'],
  [/^\/sos(\/|$)/, 'sos'],
  [/(^|\/)fall-events(\/|$)/, 'falls'],
  [/(^|\/)cameras(\/|$)/, 'cameras'],
  [/^\/notifications(\/|$)/, 'notifications'],
];

const WRONG_CODES = new Set<string>([
  ErrorCode.LOGIN_CODE_INVALID,
  ErrorCode.LOGIN_CODE_EXPIRED,
  ErrorCode.CONTACT_CODE_INVALID,
]);

/** Counts what happened, never by whom: neither user, address nor path is kept. */
@Injectable()
export class RequestCounterMiddleware implements NestMiddleware {
  constructor(private readonly counters: ServiceCountersService) {}

  use(request: Request, response: Response, next: NextFunction) {
    const startedAt = performance.now();
    const path = request.originalUrl.split('?')[0].replace(/^\/api\/v\d+/, '');
    response.once('finish', () => {
      const area = areaOf(path);
      if (!area) return;
      const { statusCode } = response;
      this.counters.add(`area.${area}`, {
        failed: statusCode >= 500,
        durationMs: performance.now() - startedAt,
      });
      const code = response.locals.errorCode as string | undefined;
      const signal = signalOf(path, statusCode, code);
      if (signal) this.counters.add(`signal.${signal}`);
    });
    next();
  }
}

export function areaOf(path: string) {
  return AREAS.find(([pattern]) => pattern.test(path))?.[1] ?? 'api';
}

/** The kinds of trouble Security watches, as totals. */
export function signalOf(path: string, status: number, code?: string) {
  if (code === ErrorCode.LOGIN_CODE_LIMIT) return 'code_limit';
  if (status === 429) return 'rate_limited';
  if (code && WRONG_CODES.has(code)) return 'wrong_code';
  if (path === '/auth/login' && status === 401) return 'login_failed';
  if (code === ErrorCode.FAMILY_INVITE_CODE_INVALID) return 'wrong_invite_code';
  return null;
}
