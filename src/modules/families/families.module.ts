import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { FamiliesController } from './families.controller';
import { FamilyMembersController } from './family-members.controller';
import { FamiliesService } from './families.service';
import { FamiliesRepository } from './families.repository';
import { FamilyAccessService } from './family-access.service';
import { KinLinksController } from './kin-links.controller';
import { KinLinksRepository } from './kin-links.repository';
import { KinLinksService } from './kin-links.service';

@Module({
  imports: [NotificationsModule],
  controllers: [
    FamiliesController,
    FamilyMembersController,
    KinLinksController,
  ],
  providers: [
    FamiliesService,
    FamiliesRepository,
    FamilyAccessService,
    KinLinksRepository,
    KinLinksService,
  ],
  exports: [
    FamiliesService,
    FamiliesRepository,
    FamilyAccessService,
    KinLinksService,
  ],
})
export class FamiliesModule {}
