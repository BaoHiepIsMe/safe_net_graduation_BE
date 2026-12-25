import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from '@nestjs/common';
import { RequestCounterMiddleware } from './request-counter.middleware';
import { ServiceCountersService } from './service-counters.service';

/** Counts requests by area; see admin.service_counters. */
@Module({
  providers: [ServiceCountersService],
  exports: [ServiceCountersService],
})
export class MetricsModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestCounterMiddleware).forRoutes('{*path}');
  }
}
