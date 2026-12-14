import { Module } from '@nestjs/common';
import { FamiliesModule } from '../families/families.module';
import { GeofencesModule } from '../geofences/geofences.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { LocationsController } from './locations.controller';
import { LocationsRepository } from './locations.repository';
import { LocationsService } from './locations.service';
import { LocationWatchService } from './location-watch.service';
import { SignalLossSchedulerService } from './signal-loss-scheduler.service';

@Module({
  imports: [FamiliesModule, GeofencesModule, NotificationsModule],
  controllers: [LocationsController],
  providers: [
    LocationsService,
    LocationsRepository,
    LocationWatchService,
    SignalLossSchedulerService,
  ],
  exports: [LocationsService, LocationsRepository, LocationWatchService],
})
export class LocationsModule {}
