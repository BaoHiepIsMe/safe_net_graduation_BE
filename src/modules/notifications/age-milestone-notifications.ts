import {
  MINOR_MAX_AGE,
  getAgeInVietnam,
  minorBirthDateCutoff,
} from '../../common/utils/age.util';
import { Prisma } from '../../generated/prisma/client';
import { findCareManagerUserIds } from '../families/care-scope.util';
import {
  ADULT_GREETING_GRACE_DAYS,
  ADULT_NOTICE_DAYS,
  NOTIFICATION_SOURCE_MEMBER_TURNING_ADULT,
  NOTIFICATION_SOURCE_PROFILE_TURNED_ADULT,
} from './notifications.constants';
import { createOnce, CreatedNotifications } from './source-notifications';

const DAY_MS = 24 * 60 * 60 * 1000;

type Db = Prisma.TransactionClient;

export interface AgeMilestoneCandidates {
  /** family_members.id of minors who turn 18 within the notice window. */
  turningMemberIds: string[];
  /** profiles.id of members who turned 18 within the grace window. */
  turnedUserIds: string[];
}

/**
 * The 18th birthday as a calendar date (`YYYY-MM-DD`). A 29 February birth
 * counts from 1 March in a non-leap year, matching `getAgeInVietnam`.
 */
export function adultBirthday(dateOfBirth: Date): string {
  const year = dateOfBirth.getUTCFullYear() + MINOR_MAX_AGE;
  let month = dateOfBirth.getUTCMonth() + 1;
  let day = dateOfBirth.getUTCDate();
  const leap = new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1;
  if (month === 2 && day === 29 && !leap) {
    month = 3;
    day = 1;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function displayDate(isoDate: string): string {
  const [year, month, day] = isoDate.split('-');
  return `${day}/${month}/${year}`;
}

/** Still a minor today, and an adult within [ADULT_NOTICE_DAYS]. */
export function turnsAdultSoon(dateOfBirth: Date | null, now: Date): boolean {
  if (!dateOfBirth) return false;
  const age = getAgeInVietnam(dateOfBirth, now);
  const later = getAgeInVietnam(
    dateOfBirth,
    new Date(now.getTime() + ADULT_NOTICE_DAYS * DAY_MS),
  );
  return age === MINOR_MAX_AGE - 1 && later === MINOR_MAX_AGE;
}

/** Turned 18 today or within [ADULT_GREETING_GRACE_DAYS]. */
export function turnedAdultRecently(
  dateOfBirth: Date | null,
  now: Date,
): boolean {
  if (!dateOfBirth) return false;
  const age = getAgeInVietnam(dateOfBirth, now);
  const before = getAgeInVietnam(
    dateOfBirth,
    new Date(now.getTime() - ADULT_GREETING_GRACE_DAYS * DAY_MS),
  );
  return age === MINOR_MAX_AGE && before === MINOR_MAX_AGE - 1;
}

/** Members to notify about, skipping those already notified. */
export async function listAgeMilestoneCandidates(
  db: Db,
  now: Date,
  limit: number,
): Promise<AgeMilestoneCandidates> {
  const adultNow = minorBirthDateCutoff(now);
  const adultSoon = minorBirthDateCutoff(
    new Date(now.getTime() + ADULT_NOTICE_DAYS * DAY_MS),
  );
  const adultSince = minorBirthDateCutoff(
    new Date(now.getTime() - ADULT_GREETING_GRACE_DAYS * DAY_MS),
  );

  const turningMemberIds: string[] = [];
  let afterMember: string | undefined;
  while (turningMemberIds.length < limit) {
    const turning = await db.familyMember.findMany({
      ...(afterMember ? { cursor: { id: afterMember }, skip: 1 } : {}),
      where: {
        status: 'accepted',
        family: { status: 'active' },
        profile: { dateOfBirth: { gt: adultNow, lte: adultSoon } },
      },
      select: { id: true, profile: { select: { dateOfBirth: true } } },
      orderBy: { id: 'asc' },
      take: limit * 2,
    });
    const turningIds = turning
      .filter((m) => turnsAdultSoon(m.profile.dateOfBirth, now))
      .map((m) => m.id);
    const notifiedMembers = await alreadyNotified(
      db,
      NOTIFICATION_SOURCE_MEMBER_TURNING_ADULT,
      turningIds,
    );

    turningMemberIds.push(
      ...turningIds.filter((id) => !notifiedMembers.has(id)),
    );
    if (turning.length < limit * 2 || afterMember === turning.at(-1)?.id) break;
    afterMember = turning.at(-1)?.id;
  }
  const turnedUserIds: string[] = [];
  let afterUser: string | undefined;
  while (turnedUserIds.length < limit) {
    const turned = await db.profile.findMany({
      ...(afterUser ? { cursor: { id: afterUser }, skip: 1 } : {}),
      where: {
        dateOfBirth: { gt: adultSince, lte: adultNow },
        family_members_family_members_user_idToprofiles: {
          some: { status: 'accepted', family: { status: 'active' } },
        },
      },
      select: { id: true, dateOfBirth: true },
      orderBy: { id: 'asc' },
      take: limit * 2,
    });
    const turnedIds = turned
      .filter((p) => turnedAdultRecently(p.dateOfBirth, now))
      .map((p) => p.id);
    const greeted = await alreadyNotified(
      db,
      NOTIFICATION_SOURCE_PROFILE_TURNED_ADULT,
      turnedIds,
    );

    turnedUserIds.push(...turnedIds.filter((id) => !greeted.has(id)));
    if (turned.length < limit * 2 || afterUser === turned.at(-1)?.id) break;
    afterUser = turned.at(-1)?.id;
  }
  return {
    turningMemberIds: turningMemberIds.slice(0, limit),
    turnedUserIds: turnedUserIds.slice(0, limit),
  };
}

async function alreadyNotified(
  db: Db,
  source: string,
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db.notification.findMany({
    where: { related_table: source, related_id: { in: ids } },
    select: { related_id: true },
    distinct: ['related_id'],
  });
  return new Set(rows.map((row) => row.related_id ?? ''));
}

/**
 * Tells the care managers of family member [memberId] that the member turns
 * 18 soon. Not the member: an early notice would feel like being watched.
 */
export async function createMemberTurningAdultNotifications(
  tx: Db,
  memberId: string,
  now: Date,
): Promise<CreatedNotifications> {
  const member = await tx.familyMember.findFirst({
    where: {
      id: memberId,
      status: 'accepted',
      family: { status: 'active' },
    },
    select: {
      id: true,
      familyId: true,
      userId: true,
      displayName: true,
      familyLabel: true,
      family: { select: { familyName: true } },
      profile: {
        select: { fullName: true, dateOfBirth: true, avatarUrl: true },
      },
    },
  });
  const dateOfBirth = member?.profile.dateOfBirth ?? null;
  if (!member || !dateOfBirth || !turnsAdultSoon(dateOfBirth, now)) return [];

  const managerIds = await findCareManagerUserIds(tx, member.familyId, {
    memberId: member.id,
    userId: member.userId,
  });
  const name =
    member.displayName ?? member.profile.fullName ?? 'Thành viên gia đình';
  const birthday = adultBirthday(dateOfBirth);
  const who =
    member.displayName ?? member.profile.fullName ?? 'A family member';
  return createOnce(tx, managerIds, {
    familyId: member.familyId,
    senderUserId: null,
    type: 'member_turning_18',
    source: NOTIFICATION_SOURCE_MEMBER_TURNING_ADULT,
    sourceId: member.id,
    title: `${name} sắp đủ 18 tuổi`,
    english: {
      title: `${who} turns 18 soon`,
      message: `${who} turns 18 on ${displayDate(birthday)}. From that day, SafeNet will treat them as an adult. They can leave the family on their own, and you can review their care permissions.`,
    },
    message:
      `${name} đủ 18 tuổi vào ngày ${displayDate(birthday)}. ` +
      `Từ hôm đó SafeNet coi ${name} là người lớn: ${name} có thể tự rời ` +
      'gia đình, và bạn có thể xem lại quyền chăm sóc dành cho ' +
      `${name}.`,
    metadata: {
      memberId: member.id,
      birthday,
      detail: {
        version: 1,
        familyName: member.family.familyName,
        memberId: member.id,
        memberUserId: member.userId,
        memberName: name,
        memberAvatarUrl: member.profile.avatarUrl,
        familyLabel: member.familyLabel,
        dateOfBirth: dateOfBirth.toISOString().slice(0, 10),
      },
    },
  });
}

/** A short greeting to [userId] on (or just after) their 18th birthday. */
export async function createProfileTurnedAdultNotification(
  tx: Db,
  userId: string,
  now: Date,
): Promise<CreatedNotifications> {
  const profile = await tx.profile.findUnique({
    where: { id: userId },
    select: { id: true, dateOfBirth: true },
  });
  if (!profile || !turnedAdultRecently(profile.dateOfBirth, now)) return [];
  return createOnce(tx, [profile.id], {
    familyId: null,
    senderUserId: null,
    type: 'member_turned_18',
    source: NOTIFICATION_SOURCE_PROFILE_TURNED_ADULT,
    sourceId: profile.id,
    title: 'Chúc mừng sinh nhật 18 tuổi!',
    english: {
      title: 'Happy 18th birthday!',
      message:
        'SafeNet now treats you as an adult in your family. Have a wonderful birthday!',
    },
    message:
      'Từ hôm nay SafeNet coi bạn là người lớn trong gia đình. ' +
      'Chúc bạn một tuổi mới thật vui.',
    metadata: {},
  });
}
