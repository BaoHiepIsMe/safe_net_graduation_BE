import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { SimBalanceAiService } from './sim-balance-ai.service';
import { SimBalanceController } from './sim-balance.controller';
import { SimBalanceRepository } from './sim-balance.repository';
import { SimBalanceService } from './sim-balance.service';

@Module({
  imports: [NotificationsModule],
  controllers: [SimBalanceController],
  providers: [SimBalanceRepository, SimBalanceAiService, SimBalanceService],
})
export class SimBalanceModule {}
