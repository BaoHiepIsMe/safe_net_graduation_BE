import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ErrorCode } from '../../common/constants/error-codes';
import { DataSealer } from '../../common/crypto/data-sealer.service';
import { ConflictError, ForbiddenError } from '../../common/errors/app.error';
import { redact } from '../../common/text/sensitive-text';
import { getAgeInVietnam } from '../../common/utils/age.util';
import {
  AppRatingsRepository,
  type StoredRating,
} from './app-ratings.repository';
import type { SaveRatingDto } from './app-ratings.schemas';

/** A user's own rating of the app: one per account, theirs to change or take back. */
@Injectable()
export class AppRatingsService {
  constructor(
    private readonly repository: AppRatingsRepository,
    private readonly sealer: DataSealer,
    private readonly config: ConfigService,
  ) {}

  async read(userId: string) {
    const { dateOfBirth, rating } = await this.repository.find(userId);
    return {
      rating: rating && this.present(userId, rating),
      canRate: this.oldEnough(dateOfBirth),
    };
  }

  /**
   * Safe to repeat: when the stored rating already says the same, as after a
   * lost reply, it is returned untouched. A different rating is replaced only
   * by someone who has seen it.
   */
  async save(userId: string, dto: SaveRatingDto, now = new Date()) {
    const saved = await this.repository.save(userId, now, (current) => {
      if (!this.oldEnough(current.dateOfBirth)) {
        throw new ForbiddenError(
          'Đánh giá ứng dụng dành cho người từ đủ 18 tuổi. Hãy kiểm tra ngày sinh trong hồ sơ',
          ErrorCode.RATING_AGE_RESTRICTED,
        );
      }
      if (current.rating) {
        const { stars, highlights, comment } = this.present(
          userId,
          current.rating,
        );
        const same =
          stars === dto.stars &&
          comment === dto.comment &&
          highlights.join() === dto.highlights.join();
        if (same) return null;
      }
      if ((current.rating?.revision ?? null) !== (dto.revision ?? null)) {
        throw new ConflictError(
          'Đánh giá đã được thay đổi ở nơi khác. Hãy xem lại rồi gửi',
          ErrorCode.RATING_VERSION_CONFLICT,
        );
      }
      return {
        stars: dto.stars,
        highlights: dto.highlights,
        sealedComment: dto.comment
          ? this.sealer.seal('rating-comment', userId, dto.comment)
          : null,
        shownComment: dto.comment ? redact(dto.comment) : null,
      };
    });
    return { rating: this.present(userId, saved), canRate: true };
  }

  async remove(userId: string) {
    await this.repository.remove(userId);
  }

  private present(userId: string, rating: StoredRating) {
    const { sealedComment, ...rest } = rating;
    return {
      ...rest,
      highlights: [...rest.highlights].sort(),
      comment: sealedComment
        ? (this.sealer.open('rating-comment', userId, sealedComment) ?? '')
        : '',
    };
  }

  /** An unknown age is not taken for an adult's. */
  private oldEnough(dateOfBirth: Date | null) {
    const age = getAgeInVietnam(dateOfBirth);
    return (
      age !== null &&
      age >= (this.config.get<number>('support.ratingMinAge') ?? 18)
    );
  }
}
