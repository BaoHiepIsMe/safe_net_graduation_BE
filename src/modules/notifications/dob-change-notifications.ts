import { isMinor } from '../../common/utils/age.util';
import { Prisma } from '../../generated/prisma/client';
import {
  displayDob,
  findDobReviewers,
} from '../profiles/dob-change/dob-reviewers';
import { NOTIFICATION_SOURCE_PROFILE_CHANGE_REQUEST } from './notifications.constants';
import { CreatedNotifications, createOnce } from './source-notifications';

type Db = Prisma.TransactionClient;

const requestSelect = {
  id: true,
  userId: true,
  status: true,
  requestedDateOfBirth: true,
  previousDateOfBirth: true,
  expiresAt: true,
  user: { select: { fullName: true } },
  decider: { select: { fullName: true } },
} as const;

/** The care managers of the requester are asked to decide. */
export async function createDobChangeRequestedNotifications(
  tx: Db,
  requestId: string,
  now: Date,
): Promise<CreatedNotifications> {
  const request = await tx.profileChangeRequest.findUnique({
    where: { id: requestId },
    select: requestSelect,
  });
  if (!request || request.status !== 'pending' || request.expiresAt <= now) {
    return [];
  }
  const { reviewerIds, memberships } = await findDobReviewers(
    tx,
    request.userId,
  );
  const name = request.user.fullName ?? 'Một thành viên';
  const becomesAdult = !isMinor(request.requestedDateOfBirth, now);
  return createOnce(tx, reviewerIds, {
    familyId: memberships[0]?.familyId ?? null,
    senderUserId: request.userId,
    type: 'dob_change_requested',
    source: NOTIFICATION_SOURCE_PROFILE_CHANGE_REQUEST,
    sourceId: request.id,
    title: `${name} muốn sửa ngày sinh`,
    message:
      `${name} muốn đổi ngày sinh từ ${displayDob(request.previousDateOfBirth)} ` +
      `thành ${displayDob(request.requestedDateOfBirth)}. Khi đó SafeNet sẽ ` +
      `coi ${name} là ${becomesAdult ? 'người lớn' : 'trẻ em'}, nên cần bạn duyệt.`,
    metadata: {
      requestId: request.id,
      ...(memberships[0] ? { memberId: memberships[0].memberId } : {}),
    },
  });
}

/** The requester hears the decision. */
export async function createDobChangeDecidedNotifications(
  tx: Db,
  requestId: string,
): Promise<CreatedNotifications> {
  const request = await tx.profileChangeRequest.findUnique({
    where: { id: requestId },
    select: requestSelect,
  });
  if (
    !request ||
    (request.status !== 'approved' && request.status !== 'rejected')
  ) {
    return [];
  }
  const approved = request.status === 'approved';
  const by = request.decider?.fullName ?? 'Người quản lý';
  return createOnce(tx, [request.userId], {
    familyId: null,
    senderUserId: null,
    type: 'dob_change_decided',
    source: NOTIFICATION_SOURCE_PROFILE_CHANGE_REQUEST,
    sourceId: request.id,
    title: approved
      ? 'Đã duyệt sửa ngày sinh'
      : 'Yêu cầu sửa ngày sinh không được duyệt',
    message: approved
      ? `${by} đã duyệt. Ngày sinh mới của bạn là ${displayDob(request.requestedDateOfBirth)}.`
      : `${by} không duyệt đổi ngày sinh thành ${displayDob(request.requestedDateOfBirth)}. Ngày sinh của bạn giữ nguyên.`,
    metadata: { requestId: request.id, decision: request.status },
  });
}
