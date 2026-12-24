import { Injectable } from '@nestjs/common';
import { ErrorCode } from '../../common/constants/error-codes';
import type { AuthUser } from '../../common/decorators/current-user.decorator';
import {
  BusinessRuleError,
  NotFoundError,
  UnauthorizedError,
} from '../../common/errors/app.error';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import { SupabaseService } from '../../infrastructure/supabase/supabase.service';
import { SessionsRepository } from './sessions.repository';

/** The devices an account is signed in on, and signing them out remotely. */
@Injectable()
export class SessionsService {
  constructor(
    private readonly sessions: SessionsRepository,
    private readonly supabase: SupabaseService,
    private readonly realtime: RealtimeGateway,
  ) {}

  async list(user: AuthUser) {
    const current = this.currentSession(user);
    const [devices, unidentifiedSessions] = await Promise.all([
      this.sessions.listDevices(user.id),
      this.sessions.countUnidentified(user.id, current),
    ]);
    return {
      devices: devices
        .map(({ sessionId, ...device }) => ({
          ...device,
          isCurrent: sessionId === current,
        }))
        .sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent)),
      unidentifiedSessions,
    };
  }

  async signOutDevice(user: AuthUser, deviceId: string): Promise<void> {
    const revoked = await this.sessions.revokeDevice(
      user.id,
      deviceId,
      this.currentSession(user),
    );
    if (revoked === 'current') {
      throw new BusinessRuleError(
        ErrorCode.SESSION_IS_CURRENT,
        'Đây là thiết bị đang dùng; hãy dùng chức năng Đăng xuất',
      );
    }
    if (!revoked) {
      throw new NotFoundError(
        'Thiết bị này không còn đăng nhập',
        ErrorCode.DEVICE_NOT_FOUND,
      );
    }
    this.close(revoked);
  }

  async signOutOthers(user: Pick<AuthUser, 'id' | 'sessionId'>): Promise<void> {
    this.close(
      await this.sessions.revokeAll(user.id, this.currentSession(user)),
    );
  }

  async signOutEverywhere(userId: string): Promise<void> {
    this.close(await this.sessions.revokeAll(userId));
  }

  /** Tokens are cached for a minute and sockets stay open: end both now. */
  private close(sessionIds: string[]) {
    this.supabase.invalidateSessions(sessionIds);
    this.realtime.disconnectSessions(sessionIds);
  }

  /** Without it "every other device" would include the caller's. */
  private currentSession(user: Pick<AuthUser, 'sessionId'>): string {
    if (!user.sessionId) throw new UnauthorizedError();
    return user.sessionId;
  }
}
