import { Module } from '@nestjs/common';
import { FamiliesModule } from '../families/families.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { DobChangeController } from './dob-change/dob-change.controller';
import { DobChangeRepository } from './dob-change/dob-change.repository';
import { DobChangeService } from './dob-change/dob-change.service';
import { ProfilesController } from './profiles.controller';
import { ProfilesService } from './profiles.service';
import { ProfilesRepository } from './profiles.repository';

@Module({
  imports: [NotificationsModule, FamiliesModule],
  controllers: [ProfilesController, DobChangeController],
  providers: [
    ProfilesService,
    ProfilesRepository,
    DobChangeRepository,
    DobChangeService,
  ],
  exports: [ProfilesService, ProfilesRepository],
})
export class ProfilesModule {}
