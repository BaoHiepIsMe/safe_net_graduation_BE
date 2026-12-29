import { Module } from '@nestjs/common';
import { CryptoModule } from '../../common/crypto/crypto.module';
import { AppRatingsController } from './app-ratings.controller';
import { AppRatingsRepository } from './app-ratings.repository';
import { AppRatingsService } from './app-ratings.service';

@Module({
  imports: [CryptoModule],
  controllers: [AppRatingsController],
  providers: [AppRatingsRepository, AppRatingsService],
  exports: [AppRatingsService],
})
export class AppRatingsModule {}
