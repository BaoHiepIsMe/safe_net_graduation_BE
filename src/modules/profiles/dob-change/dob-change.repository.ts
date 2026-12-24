import { ForbiddenError } from '../../../common/errors/app.error';
import { ErrorCode } from '../../../common/constants/error-codes';
import { birthDateSchema } from '../../../common/schemas/profile.schema';
import { Injectable } from '@nestjs/common';
import { isMinor, uiModeAfterDobChange } from '../../../common/utils/age.util';
import { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { DOB_CHANGE_TRANSACTION_RETRY_LIMIT } from './dob-change.constants';
import { findDobReviewers } from './dob-reviewers';

export const safeDobRequestSelect = {
  id: true,
  userId: true,
  status: true,
  requestedDateOfBirth: true,
  previousDateOfBirth: true,
  rejectionReason: true,
  expiresAt: true,
  decidedAt: true,
  createdAt: true,
  user: { select: { fullName: true, avatarUrl: true, gender: true } },
  decider: { select: { fullName: true } },
} as const;

export type DobRequestRow = Prisma.ProfileChangeRequestGetPayload<{
  select: typeof safeDobRequestSelect;
}>;

export type DecideOutcome =
  | { outcome: 'decided'; request: DobRequestRow }
  | { outcome: 'not_found' }
  | { outcome: 'closed' };

@Injectable()
export class DobChangeRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The oldest active family [viewerId] and [userId] are both accepted in:
   * the requester's membership there and the viewer's member id.
   */
  async sharedFamily(viewerId: string, userId: string) {
    const row = await this.prisma.familyMember.findFirst({
      where: {
        userId,
        status: 'accepted',
        family: {
          status: 'active',
          members: { some: { userId: viewerId, status: 'accepted' } },
        },
      },
      select: {
        id: true,
        familyId: true,
        familyLabel: true,
        family: {
          select: {
            members: {
              where: { userId: viewerId, status: 'accepted' },
              select: { id: true },
              take: 1,
            },
          },
        },
      },
      orderBy: [{ acceptedAt: 'asc' }, { id: 'asc' }],
    });
    const viewerMemberId = row?.family.members[0]?.id;
    if (!row || !viewerMemberId) return null;
    return {
      familyId: row.familyId,
      memberId: row.id,
      familyLabel: row.familyLabel,
      viewerMemberId,
    };
  }

  async reviewerIds(userId: string): Promise<string[]> {
    return (await findDobReviewers(this.prisma, userId)).reviewerIds;
  }

  /** Other adults in the user's families, per family (sole-manager case). */
  async otherAdultsByFamily(userId: string, now: Date) {
    const memberships = await this.prisma.familyMember.findMany({
      where: { userId, status: 'accepted', family: { status: 'active' } },
      select: {
        id: true,
        familyId: true,
        familyLabel: true,
        displayName: true,
        profile: { select: { fullName: true, avatarUrl: true } },
        family: { select: { familyName: true } },
      },
    });
    const result: Array<{
      familyId: string;
      memberId: string;
      familyName: string;
      familyLabel: string;
      memberName: string | null;
      memberAvatarUrl: string | null;
      userIds: string[];
    }> = [];
    for (const {
      id,
      familyId,
      family,
      familyLabel,
      displayName,
      profile,
    } of memberships) {
      const members = await this.prisma.familyMember.findMany({
        where: { familyId, status: 'accepted', userId: { not: userId } },
        select: { userId: true, profile: { select: { dateOfBirth: true } } },
      });
      const userIds = members
        .filter((m) => !isMinor(m.profile.dateOfBirth, now))
        .map((m) => m.userId);
      if (userIds.length > 0)
        result.push({
          familyId,
          memberId: id,
          familyName: family.familyName,
          familyLabel,
          memberName: displayName ?? profile.fullName,
          memberAvatarUrl: profile.avatarUrl,
          userIds,
        });
    }
    return result;
  }

  findOpen(userId: string, now: Date) {
    return this.prisma.profileChangeRequest.findFirst({
      where: { userId, status: 'pending', expiresAt: { gt: now } },
      select: safeDobRequestSelect,
    });
  }

  findById(id: string) {
    return this.prisma.profileChangeRequest.findUnique({
      where: { id },
      select: safeDobRequestSelect,
    });
  }

  /** Replaces any open request of the user with a new one. */
  submit(input: {
    userId: string;
    requested: Date | null;
    previous: Date | null;
    expiresAt: Date;
  }) {
    return this.serializable(async (tx) => {
      await tx.profileChangeRequest.updateMany({
        where: { userId: input.userId, status: 'pending' },
        data: { status: 'cancelled', updatedAt: new Date() },
      });
      return tx.profileChangeRequest.create({
        data: {
          userId: input.userId,
          requestedDateOfBirth: input.requested,
          previousDateOfBirth: input.previous,
          expiresAt: input.expiresAt,
        },
        select: safeDobRequestSelect,
      });
    });
  }

  /** A direct date-of-birth change makes an open request pointless. */
  async cancelOpen(userId: string): Promise<void> {
    await this.prisma.profileChangeRequest.updateMany({
      where: { userId, status: 'pending' },
      data: { status: 'cancelled', updatedAt: new Date() },
    });
  }

  /**
   * Approves or rejects request [id] as [reviewerId]. Approval writes the
   * date of birth (and the kid UI under 13) in the same transaction.
   * Returns not_found when [reviewerId] is not (or no longer) a reviewer.
   */
  decide(
    id: string,
    reviewerId: string,
    approve: boolean,
    now: Date,
    reason?: string,
  ): Promise<DecideOutcome> {
    return this.serializable(async (tx) => {
      const request = await tx.profileChangeRequest.findUnique({
        where: { id },
        select: {
          id: true,
          userId: true,
          status: true,
          expiresAt: true,
          requestedDateOfBirth: true,
        },
      });
      if (!request) return { outcome: 'not_found' as const };
      const { reviewerIds } = await findDobReviewers(tx, request.userId);
      if (!reviewerIds.includes(reviewerId)) {
        return { outcome: 'not_found' as const };
      }
      if (request.status !== 'pending' || request.expiresAt <= now) {
        return { outcome: 'closed' as const };
      }
      if (approve) {
        const dob = request.requestedDateOfBirth;
        if (
          (dob &&
            !birthDateSchema.safeParse(dob.toISOString().slice(0, 10))
              .success) ||
          (isMinor(dob, now) &&
            (await tx.familyMember.findFirst({
              where: {
                userId: request.userId,
                status: 'accepted',
                canManageCare: true,
                family: { status: 'active' },
              },
              select: { id: true },
            })))
        ) {
          throw new ForbiddenError(
            'Ngày sinh không phù hợp với vai trò quản lý hiện tại.',
            ErrorCode.MEMBER_ROLE_CHANGE_DENIED,
          );
        }
        const current = await tx.profile.findUnique({
          where: { id: request.userId },
          select: { uiMode: true },
        });
        // Under 13 uses the kid interface; 13 or older leaves it.
        const uiMode = uiModeAfterDobChange(
          current?.uiMode,
          request.requestedDateOfBirth,
          now,
        );
        await tx.profile.update({
          where: { id: request.userId },
          data: {
            dateOfBirth: request.requestedDateOfBirth,
            ...(uiMode ? { uiMode } : {}),
          },
        });
      }
      const decided = await tx.profileChangeRequest.update({
        where: { id },
        data: {
          status: approve ? 'approved' : 'rejected',
          rejectionReason: approve ? null : reason?.trim() || null,
          decidedBy: reviewerId,
          decidedAt: now,
          updatedAt: now,
        },
        select: safeDobRequestSelect,
      });
      return { outcome: 'decided' as const, request: decided };
    });
  }

  /** Whether [viewerId] may decide requests of [userId] right now. */
  async isReviewer(viewerId: string, userId: string): Promise<boolean> {
    return (await this.reviewerIds(userId)).includes(viewerId);
  }

  private async serializable<T>(
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (
      let attempt = 1;
      attempt <= DOB_CHANGE_TRANSACTION_RETRY_LIMIT;
      attempt++
    ) {
      try {
        return await this.prisma.$transaction(work, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error) {
        // P2034: serialization conflict; P2002: two submits raced on the
        // one-open-request index. Both are safe to run again.
        const retryable =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === 'P2034' || error.code === 'P2002');
        if (!retryable || attempt === DOB_CHANGE_TRANSACTION_RETRY_LIMIT) {
          throw error;
        }
      }
    }
    throw new Error('Unreachable date-of-birth transaction retry state');
  }
}
