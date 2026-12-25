export const MEMBERSHIP_STATUSES = [
  'pending',
  'requested',
  'accepted',
  'rejected',
  'removed',
] as const;

export const FAMILY_LABELS = [
  'father',
  'mother',
  'son',
  'daughter',
  'grandfather',
  'grandmother',
  'caregiver',
  'other',
  'husband',
  'wife',
  'brother',
  'sister',
  'grandchild',
  'paternal_grandfather',
  'paternal_grandmother',
  'maternal_grandfather',
  'maternal_grandmother',
  'uncle',
  'aunt',
  /** Bác: an older sibling of a parent, either gender. */
  'elder_uncle',
  'son_in_law',
  'daughter_in_law',
] as const;

export type FamilyLabelType = (typeof FAMILY_LABELS)[number];

/**
 * Whether a member is a hired caregiver. New apps send `isHired` on its own,
 * so relabelling never changes permissions; older apps do not send it and
 * keep the legacy rule "label caregiver = hired".
 */
export function resolveIsHired(
  familyLabel: string | undefined,
  isHired: boolean | undefined,
): boolean {
  return isHired ?? familyLabel === 'caregiver';
}

export const ACTIVE_FAMILY_STATUS = 'active';
export const ARCHIVED_FAMILY_STATUS = 'archived';

export const INVITATION_TTL_DAYS = 7;
export const INVITE_CODE_TTL_DAYS = 7;
// No 0/O/1/I/L: codes are read aloud and typed by hand.
export const INVITE_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
// New codes are 6 characters (Figma 01.11b). Codes made before stay
// 8 characters until they expire or are renewed; joining accepts both.
export const INVITE_CODE_LENGTH = 6;

export const JOIN_SOURCES = ['code', 'qr'] as const;

/** Below this battery percent a member counts as low in the switcher. */
export const FAMILY_LOW_BATTERY_PERCENT = 20;

/**
 * The four manager permissions of screen 02.9. Each is held by a care
 * manager unless switched off (stored false); the owner always holds all.
 */
export const MANAGER_PERMISSIONS = [
  'canViewLocation',
  'receivesAlerts',
  'canApproveMembers',
  'canManageZones',
] as const;
export type ManagerPermission = (typeof MANAGER_PERMISSIONS)[number];

export function holdsPermission(
  member: {
    userId: string;
    canManageCare?: boolean | null;
    family?: { ownerUserId: string } | null;
  } & Partial<Record<ManagerPermission, boolean | null>>,
  permission: ManagerPermission,
): boolean {
  if (member.family?.ownerUserId === member.userId) return true;
  return Boolean(member.canManageCare) && member[permission] !== false;
}

/** Prisma filter: the permission is not switched off (null or true). */
export function permissionNotOff(permission: ManagerPermission) {
  return { OR: [{ [permission]: null }, { [permission]: true }] };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** A resent invitation notifies again only this long after the last send. */
export const INVITATION_RESEND_COOLDOWN_MS = 60_000;

/** Invitations and join requests expire INVITATION_TTL_DAYS after the last send (`invitedAt`). */
export function invitationExpiresAt(invitedAt: Date): Date {
  return new Date(invitedAt.getTime() + INVITATION_TTL_DAYS * DAY_MS);
}

/** Oldest `invitedAt` that is still valid at [now]. */
export function invitationCutoff(now: Date): Date {
  return new Date(now.getTime() - INVITATION_TTL_DAYS * DAY_MS);
}

export function inviteCodeExpiry(now: Date): Date {
  return new Date(now.getTime() + INVITE_CODE_TTL_DAYS * DAY_MS);
}
