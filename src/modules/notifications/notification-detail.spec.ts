import {
  memberRoleSnapshot,
  safeNotificationDetail,
} from './notification-detail';

describe('notification event snapshots', () => {
  it('a hired owner remains subject to the camera API restriction', () => {
    const owner = memberRoleSnapshot(
      { userId: 'owner', isHired: true },
      'owner',
    );
    expect(owner.role).toBe('owner');
    expect(owner.permissions).not.toContain('cameras');
  });
  it('keeps historical before/after values and strips unapproved fields', () => {
    const detail = safeNotificationDetail({
      version: 1,
      memberName: 'An',
      roleBefore: 'member',
      roleAfter: 'care',
      permissionsBefore: [],
      permissionsAfter: ['reminders'],
      fcmToken: 'secret',
      device: { installationId: 'hidden' },
    });
    expect(detail).toEqual({
      version: 1,
      memberName: 'An',
      roleBefore: 'member',
      roleAfter: 'care',
      permissionsBefore: [],
      permissionsAfter: ['reminders'],
    });
    expect(
      safeNotificationDetail({ version: 2, memberName: 'An' }),
    ).toBeUndefined();
    expect(
      safeNotificationDetail({
        version: 1,
        permissionsAfter: ['delete_everything'],
      }),
    ).toBeUndefined();
  });
  it('uses actual role gates for manager, hired caregiver and owner', () => {
    expect(
      memberRoleSnapshot(
        { userId: 'u', canManageCare: true, canManageZones: false },
        'owner',
      ),
    ).toEqual({
      role: 'care',
      permissions: ['reminders', 'emergencyAlerts', 'cameras'],
    });
    expect(
      memberRoleSnapshot(
        { userId: 'u', canManageCare: true, isHired: true },
        'owner',
      ).permissions,
    ).toEqual(['reminders', 'emergencyAlerts', 'zones']);
    expect(
      memberRoleSnapshot({ userId: 'owner' }, 'owner').permissions,
    ).toContain('archive');
  });
});
