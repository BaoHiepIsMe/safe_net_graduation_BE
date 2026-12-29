export const ADMIN_ROLES = [
  'super_admin',
  'support',
  'security',
  'auditor',
] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

/**
 * What each role may do. A permission only opens the action; which records it
 * covers is decided in the database: by assignment, or every case for a Super
 * Admin. There is no wildcard, and
 * nothing here reads location, camera, chat, SOS, health or family data: the
 * portal's database role cannot reach those tables at all.
 */
const ROLE_PERMISSIONS = {
  super_admin: [
    'dashboard.read',
    'accounts.read_masked',
    'accounts.search',
    'accounts.send_guidance',
    'deletions.read',
    'tickets.read_queue',
    'tickets.assign',
    'tickets.read_assigned',
    'tickets.reply',
    'tickets.escalate',
    'ratings.read_summary',
    'ratings.read_assigned_redacted',
    'ratings.update_status',
    'security.read_summary',
    'security.assign',
    'security.read_assigned',
    'security.handle',
    'restrictions.read',
    'restrictions.propose',
    'announcements.read',
    'announcements.write',
    'health.read',
    'staff.read',
    'staff.propose',
    'approvals.read',
    'approvals.decide',
    'audit.read',
    'audit.verify',
  ],
  support: [
    'dashboard.read',
    'accounts.read_masked',
    'accounts.search',
    'accounts.send_guidance',
    'deletions.read',
    'tickets.read_assigned',
    'tickets.reply',
    'tickets.escalate',
    'ratings.read_summary',
    'ratings.read_assigned_redacted',
    'ratings.update_status',
    'health.read',
    'audit.read',
  ],
  security: [
    'dashboard.read',
    'accounts.read_masked',
    'accounts.search',
    'security.read_summary',
    'security.read_assigned',
    'security.handle',
    'sessions.revoke',
    'restrictions.read',
    'restrictions.propose',
    'approvals.read',
    'health.read',
    'audit.read',
  ],
  auditor: ['dashboard.read', 'health.read', 'audit.read', 'audit.verify'],
} as const satisfies Record<AdminRole, readonly string[]>;

export type AdminPermission =
  (typeof ROLE_PERMISSIONS)[keyof typeof ROLE_PERMISSIONS][number];

export function permissionsOf(role: AdminRole): readonly AdminPermission[] {
  return ROLE_PERMISSIONS[role];
}

export function isAllowed(role: AdminRole, permission: AdminPermission) {
  return permissionsOf(role).includes(permission);
}
