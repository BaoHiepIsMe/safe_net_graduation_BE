import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiZodBody, zod } from '../../common/swagger/zod-body';
import { type SaveRatingDto, saveRatingSchema } from './app-ratings.schemas';
import { AppRatingsService } from './app-ratings.service';

@ApiTags('App rating')
@ApiBearerAuth('JWT-auth')
@Controller('me/app-rating')
export class AppRatingsController {
  constructor(private readonly ratings: AppRatingsService) {}

  @Get()
  @ApiOperation({ summary: 'Đánh giá ứng dụng của chính mình, nếu có' })
  read(@CurrentUser('id') userId: string) {
    return this.ratings.read(userId);
  }

  @Put()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Gửi hoặc sửa đánh giá của chính mình' })
  @ApiZodBody(saveRatingSchema)
  save(
    @CurrentUser('id') userId: string,
    @Body(zod(saveRatingSchema)) dto: SaveRatingDto,
  ) {
    return this.ratings.save(userId, dto);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Rút đánh giá của chính mình' })
  remove(@CurrentUser('id') userId: string) {
    return this.ratings.remove(userId);
  }
}
