import { z } from 'zod';

const text = z.string().max(500).nullable().optional();
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable()
  .optional();
const role = z.enum(['owner', 'care', 'member']).optional();
const permissions = z
  .array(
    z.enum(['reminders', 'emergencyAlerts', 'zones', 'cameras', 'archive']),
  )
  .max(5)
  .optional();

/** Only display snapshots. Never return arbitrary metadata or device secrets. */
export const notificationDetailSchema = z.object({
  version: z.literal(1),
  familyName: text,
  memberId: text,
  memberUserId: text,
  memberName: text,
  memberAvatarUrl: z.string().max(2048).nullable().optional(),
  familyLabel: text,
  gender: z.enum(['male', 'female', 'other']).nullable().optional(),
  actorUserId: text,
  actorName: text,
  actorRole: role,
  proposerName: text,
  proposerRole: role,
  roleBefore: role,
  roleAfter: role,
  permissionsBefore: permissions,
  permissionsAfter: permissions,
  dateOfBirth: day,
  previousDateOfBirth: day,
  nextDateOfBirth: day,
  previousUiMode: text,
  nextUiMode: text,
  remainingMembers: z.number().int().nonnegative().optional(),
  memberCount: z.number().int().nonnegative().optional(),
  relationBefore: text,
  relationAfter: text,
  note: text,
  inviteCode: z.string().max(20).nullable().optional(),
  deviceName: text,
  simSlot: z.number().int().min(0).max(7).nullable().optional(),
  carrierName: text,
  ussdCode: z.string().max(20).nullable().optional(),
  checkedAt: z.string().datetime({ offset: true }).nullable().optional(),
  thresholdVnd: z.number().int().nonnegative().optional(),
});
export type NotificationDetail = z.infer<typeof notificationDetailSchema>;

export const notificationDetailDoc = {
  type: 'object',
  additionalProperties: false,
  required: ['version'],
  description:
    'Giá trị tại thời điểm phát sinh sự kiện; không thay bằng hồ sơ hiện tại. Thông báo cũ có thể chưa có detail.',
  properties: {
    version: { type: 'integer', enum: [1] },
    ...Object.fromEntries(
      [
        'familyName',
        'memberId',
        'memberUserId',
        'memberName',
        'memberAvatarUrl',
        'familyLabel',
        'gender',
        'actorUserId',
        'actorName',
        'actorRole',
        'proposerName',
        'proposerRole',
        'roleBefore',
        'roleAfter',
        'previousUiMode',
        'nextUiMode',
        'relationBefore',
        'relationAfter',
        'note',
        'inviteCode',
        'deviceName',
        'carrierName',
        'ussdCode',
      ].map((key) => [key, { type: 'string', nullable: true }]),
    ),
    ...Object.fromEntries(
      ['dateOfBirth', 'previousDateOfBirth', 'nextDateOfBirth'].map((key) => [
        key,
        { type: 'string', format: 'date', nullable: true },
      ]),
    ),
    checkedAt: { type: 'string', format: 'date-time', nullable: true },
    remainingMembers: { type: 'integer', minimum: 0 },
    memberCount: { type: 'integer', minimum: 0 },
    simSlot: { type: 'integer', nullable: true, minimum: 0, maximum: 7 },
    thresholdVnd: { type: 'integer', minimum: 0 },
    permissionsBefore: {
      type: 'array',
      items: {
        type: 'string',
        enum: ['reminders', 'emergencyAlerts', 'zones', 'cameras', 'archive'],
      },
    },
    permissionsAfter: {
      type: 'array',
      items: {
        type: 'string',
        enum: ['reminders', 'emergencyAlerts', 'zones', 'cameras', 'archive'],
      },
    },
  },
};

export function safeNotificationDetail(
  value: unknown,
): NotificationDetail | undefined {
  const parsed = notificationDetailSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function memberDisplaySnapshot(member: {
  id: string;
  userId: string;
  displayName?: string | null;
  familyLabel?: string;
  family?: { familyName?: string | null } | null;
  profile?: {
    fullName?: string | null;
    avatarUrl?: string | null;
    gender?: string | null;
  } | null;
}): NotificationDetail {
  return {
    version: 1,
    familyName: member.family?.familyName,
    memberId: member.id,
    memberUserId: member.userId,
    memberName: member.displayName ?? member.profile?.fullName,
    memberAvatarUrl: member.profile?.avatarUrl,
    familyLabel: member.familyLabel,
    gender:
      member.profile?.gender === 'male' || member.profile?.gender === 'female'
        ? member.profile.gender
        : null,
  };
}

/** Effective capabilities, with the same owner/manager/hired gates as the APIs. */
export function memberRoleSnapshot(
  member: {
    userId: string;
    canManageCare?: boolean | null;
    isHired?: boolean | null;
    canManageZones?: boolean | null;
  },
  ownerUserId: string,
): {
  role: 'owner' | 'care' | 'member';
  permissions: NonNullable<NotificationDetail['permissionsAfter']>;
} {
  const owner = member.userId === ownerUserId;
  const care = owner || member.canManageCare === true;
  return {
    role: owner ? 'owner' : care ? 'care' : 'member',
    permissions: [
      ...(care ? (['reminders', 'emergencyAlerts'] as const) : []),
      ...(care && (owner || member.canManageZones !== false)
        ? (['zones'] as const)
        : []),
      ...(care && !member.isHired ? (['cameras'] as const) : []),
      ...(owner ? (['archive'] as const) : []),
    ],
  };
}
