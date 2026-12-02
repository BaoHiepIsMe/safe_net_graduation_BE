import { Module } from '@nestjs/common';
import { FamiliesModule } from '../families/families.module';
import { FallEventsController } from './fall-events.controller';
import { FallEventsRepository } from './fall-events.repository';
import { FallEventsService } from './fall-events.service';

@Module({
  imports: [FamiliesModule],
  controllers: [FallEventsController],
  providers: [FallEventsRepository, FallEventsService],
})
export class FallEventsModule {}
