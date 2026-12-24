import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { SessionsRepository } from './sessions.repository';
import { SessionsService } from './sessions.service';
import { AccountSessionsRepository } from './account-sessions.repository';
import { DeviceChangeNoticesService } from './device-change-notices.service';
import { LoginEmailsRepository } from './login-emails.repository';
import { LoginEmailsService } from './login-emails.service';
import { SingleDeviceService } from './single-device.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { ProfilesModule } from '../profiles/profiles.module';

@Module({
  imports: [ProfilesModule, NotificationsModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    SessionsService,
    SessionsRepository,
    SingleDeviceService,
    AccountSessionsRepository,
    DeviceChangeNoticesService,
    LoginEmailsService,
    LoginEmailsRepository,
  ],
  exports: [AuthService, SessionsService, SingleDeviceService],
})
export class AuthModule {}
