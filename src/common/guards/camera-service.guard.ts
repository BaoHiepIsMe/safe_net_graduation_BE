import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ServiceUnavailableError,
  UnauthorizedError,
} from '../errors/app.error';
import { secretMatches } from '../utils/secret-compare.util';

/**
 * Lets only the camera gateway and AI worker in: they present
 * `CAMERA_SERVICE_TOKEN` as a Bearer token. Use on `@Public()` routes, since
 * these callers have no Supabase session.
 */
@Injectable()
export class CameraServiceGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const expected = this.config.get<string>('cameras.serviceToken') ?? '';
    if (!expected) {
      throw new ServiceUnavailableError('Dịch vụ camera chưa được cấu hình');
    }
    const header: unknown = context.switchToHttp().getRequest()
      .headers?.authorization;
    const token =
      typeof header === 'string' && header.startsWith('Bearer ')
        ? header.slice('Bearer '.length)
        : undefined;
    if (!secretMatches(token, expected)) {
      throw new UnauthorizedError('Thông tin xác thực dịch vụ không hợp lệ');
    }
    return true;
  }
}
