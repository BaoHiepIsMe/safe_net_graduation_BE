import {
  applyDecorators,
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
  Logger,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ErrorCode } from '../../common/constants/error-codes';
import { AppError } from '../../common/errors/app.error';
import { PrismaService } from '../../infrastructure/database/prisma.service';

/**
 * Everything a restriction can touch. SOS, fall alerts, calls, location,
 * sign-in, recovery and support are not here and must never be.
 */
export const RESTRICTABLE_FEATURES = ['chat_send', 'family_invite'] as const;
export type RestrictableFeature = (typeof RESTRICTABLE_FEATURES)[number];

const FEATURE_KEY = 'restrictedFeature';
const NAMES: Record<RestrictableFeature, string> = {
  chat_send: 'gửi tin nhắn',
  family_invite: 'mời người vào gia đình',
};

/**
 * Asks the database on every request, so a restriction holds for each device,
 * a queued offline message and a retry alike, and ends on time by itself.
 */
@Injectable()
export class RestrictedFeatureGuard implements CanActivate {
  private readonly logger = new Logger(RestrictedFeatureGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const feature = this.reflector.get<RestrictableFeature>(
      FEATURE_KEY,
      context.getHandler(),
    );
    const { user } = context
      .switchToHttp()
      .getRequest<{ user: { id: string } }>();
    const active = await this.find(user.id, feature);
    if (!active) return true;
    const until = new Intl.DateTimeFormat('vi-VN', {
      dateStyle: 'short',
      timeStyle: 'short',
      timeZone: 'Asia/Ho_Chi_Minh',
    }).format(active.endsAt);
    throw new AppError(
      ErrorCode.FEATURE_RESTRICTED,
      `Tài khoản của bạn tạm thời không thể ${NAMES[feature]} đến ${until}. ` +
        `SOS, cuộc gọi và cảnh báo vẫn hoạt động. Nếu thấy không đúng, hãy gửi khiếu nại kèm mã ${active.ref} trong Yêu cầu hỗ trợ`,
      HttpStatus.FORBIDDEN,
      { ref: active.ref, feature, endsAt: active.endsAt },
    );
  }

  /** A fault in the portal's tables must not silence a family. */
  private async find(userId: string, feature: RestrictableFeature) {
    try {
      const [row] = await this.prisma.$queryRaw<
        { ref: string; endsAt: Date }[]
      >`SELECT ref, ends_at AS "endsAt"
        FROM admin.active_restriction(${userId}::uuid, ${feature})`;
      return row;
    } catch {
      this.logger.error('Restrictions could not be read; the request passes');
      return undefined;
    }
  }
}

/** Refuses the route to accounts restricted from [feature]. */
export const RestrictedFeature = (feature: RestrictableFeature) =>
  applyDecorators(
    SetMetadata(FEATURE_KEY, feature),
    UseGuards(RestrictedFeatureGuard),
  );
