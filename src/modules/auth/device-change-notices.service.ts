import { Injectable, Logger } from '@nestjs/common';
import { FirebaseService } from '../../infrastructure/firebase/firebase.service';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import { NotificationsService } from '../notifications/notifications.service';
import { SESSION_REPLACED_EVENT } from './login.constants';
import { LoginEmailsService } from './login-emails.service';
import { SessionsRepository } from './sessions.repository';
import { SessionsService } from './sessions.service';

/**
 * What follows once an account runs on a new device. The sign-in itself is
 * already stored, so each step may fail without undoing it or the others.
 */
@Injectable()
export class DeviceChangeNoticesService {
  private readonly logger = new Logger(DeviceChangeNoticesService.name);

  constructor(
    private readonly repository: SessionsRepository,
    private readonly sessions: SessionsService,
    private readonly realtime: RealtimeGateway,
    private readonly firebase: FirebaseService,
    private readonly emails: LoginEmailsService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Ends every other session, telling those devices why first. */
  async signOutOthers(
    user: { id: string; sessionId: string },
    replacement: { deviceName: string | null; at: Date } | null,
  ) {
    await this.attempt('Signing the previous device out', async () => {
      // Read before the sign-out below clears the push tokens.
      const others = replacement
        ? await this.repository.listOtherDevices(user.id, user.sessionId)
        : [];
      const data = {
        deviceName: replacement?.deviceName ?? '',
        replacedAt: replacement?.at.toISOString() ?? '',
      };
      for (const { sessionId } of others) {
        if (sessionId) {
          this.realtime.emitToSession(sessionId, SESSION_REPLACED_EVENT, data);
        }
      }
      await this.sessions.signOutOthers(user);
      await Promise.all(
        others.flatMap(({ fcmToken }) =>
          fcmToken
            ? [
                this.firebase.sendDataMessage({
                  token: fcmToken,
                  data: { type: 'session_replaced', userId: user.id, ...data },
                  androidPriority: 'high',
                }),
              ]
            : [],
        ),
      );
    });
  }

  async announce(input: {
    userId: string;
    sessionId: string;
    deviceName: string | null;
    at: Date;
    /** Set when a device was signed out by this sign-in. */
    replaced: { deviceName: string | null } | null;
  }) {
    if (input.replaced) {
      await this.attempt('The device-change e-mail', () =>
        this.emails.queueDeviceChanged(input.userId, {
          newDevice: input.deviceName,
          oldDevice: input.replaced!.deviceName,
          at: input.at.toISOString(),
        }),
      );
    }
    await this.attempt('The device-change notice', () =>
      this.notifications.processDeviceChanged(input.sessionId),
    );
  }

  private async attempt(what: string, work: () => Promise<unknown>) {
    try {
      await work();
    } catch {
      this.logger.warn(`${what} failed`);
    }
  }
}
