import { Injectable } from '@nestjs/common';
import { ACTIVE_STATUS } from '../../common/constants/account-status';
import { ForbiddenError } from '../../common/errors/app.error';
import { PrismaService } from '../../infrastructure/database/prisma.service';

const ratingSelect = {
  stars: true,
  highlights: true,
  sealedComment: true,
  revision: true,
  updatedAt: true,
} as const;

export interface StoredRating {
  stars: number;
  highlights: string[];
  sealedComment: string | null;
  revision: string;
  updatedAt: Date;
}

export interface RatingDecision {
  stars: number;
  highlights: string[];
  sealedComment: string | null;
  /** The filtered comment for Support; null when there is none to show. */
  shownComment: string | null;
}

@Injectable()
export class AppRatingsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async find(userId: string) {
    const [profile, rating] = await Promise.all([
      this.prisma.profile.findUniqueOrThrow({
        where: { id: userId },
        select: { dateOfBirth: true },
      }),
      this.prisma.appRating.findUnique({
        where: { userId },
        select: ratingSelect,
      }),
    ]);
    return { dateOfBirth: profile.dateOfBirth, rating };
  }

  /**
   * One writer per account at a time: the profile row is locked first, which
   * also keeps a rating from landing after the account was erased. [decide]
   * sees the current rating and returns the new one, or null to keep it.
   */
  save(
    userId: string,
    now: Date,
    decide: (current: {
      dateOfBirth: Date | null;
      rating: StoredRating | null;
    }) => RatingDecision | null,
  ): Promise<StoredRating> {
    return this.prisma.$transaction(async (tx) => {
      const [profile] = await tx.$queryRaw<{ dateOfBirth: Date | null }[]>`
        SELECT date_of_birth AS "dateOfBirth" FROM public.profiles
        WHERE id = ${userId}::uuid AND account_status = ${ACTIVE_STATUS}
        FOR NO KEY UPDATE`;
      if (!profile) throw new ForbiddenError();
      const current = await tx.appRating.findUnique({
        where: { userId },
        select: ratingSelect,
      });
      const next = decide({ ...profile, rating: current });
      if (!next) return current!;

      const { shownComment, ...data } = next;
      const revision = crypto.randomUUID();
      const saved = await tx.appRating.upsert({
        where: { userId },
        create: { ...data, userId, revision, createdAt: now, updatedAt: now },
        update: { ...data, revision, updatedAt: now },
        select: ratingSelect,
      });
      await tx.adminRatingFeedback.deleteMany({ where: { userId } });
      if (shownComment) {
        await tx.$executeRaw`
          INSERT INTO admin.rating_feedback (user_id, comment, assignee_id, updated_at)
          VALUES (${userId}::uuid, ${shownComment}, admin.next_support(), ${now})`;
      }
      await tx.adminMail.deleteMany({ where: { userId, kind: 'rating' } });
      await tx.adminMail.create({
        data: { kind: 'rating', userId, revision, nextAttemptAt: now },
        select: { id: true },
      });
      return saved;
    });
  }

  /** The feedback row goes with it (foreign key). */
  async remove(userId: string) {
    await this.prisma.$transaction([
      this.prisma.adminMail.deleteMany({ where: { userId, kind: 'rating' } }),
      this.prisma.appRating.deleteMany({ where: { userId } }),
    ]);
  }
}
