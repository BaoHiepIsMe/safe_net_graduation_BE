import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AppRatingsModule } from '../app-ratings/app-ratings.module';
import { AccountController } from './account.controller';
import { AccountErasureRepository } from './account-erasure.repository';
import { AccountErasureSchedulerService } from './account-erasure-scheduler.service';
import { AccountRepository } from './account.repository';
import { AccountService } from './account.service';

@Module({
  imports: [AuthModule, AppRatingsModule],
  controllers: [AccountController],
  providers: [
    AccountService,
    AccountRepository,
    AccountErasureRepository,
    AccountErasureSchedulerService,
  ],
})
export class AccountModule {}
