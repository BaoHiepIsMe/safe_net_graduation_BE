import {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../common/errors/app.error';
import { NotificationsService } from '../notifications/notifications.service';
import { FamiliesRepository } from './families.repository';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import { FamiliesService } from './families.service';
import { KinLinksService } from './kin-links.service';
import { FamilyAccessService } from './family-access.service';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const FAMILY_ID = '33333333-3333-4333-8333-333333333333';
const MEMBER_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_ID = '55555555-5555-4555-8555-555555555555';

const ADULT_DOB = new Date('1995-03-10T00:00:00.000Z');
const SENIOR_DOB = new Date('1955-08-20T00:00:00.000Z');
const MINOR_DOB = new Date('2015-04-05T00:00:00.000Z');

const family = {
  id: FAMILY_ID,
  familyName: 'Gia đình An',
  ownerUserId: OWNER_ID,
  avatarUrl: null,
  status: 'active',
  createdAt: new Date(),
  updatedAt: new Date(),
};

const member = {
  id: MEMBER_ID,
  familyId: FAMILY_ID,
  userId: USER_ID,
  familyLabel: 'other',
  displayName: null,
  status: 'accepted',
  canManageCare: false,
  careGrantedBy: null,
  isCareRecipient: false,
  careRecipientSetBy: null,
  isHired: false,
  careScopes: [],
  locationSharingEnabled: true,
  invitedAt: new Date(),
  acceptedAt: new Date(),
  removedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  family,
  profile: {
    id: USER_ID,
    fullName: 'User B',
    avatarUrl: null,
    gender: 'female',
    dateOfBirth: ADULT_DOB,
  },
};

function setup() {
  const repository: any = {
    createFamilyWithOwner: jest.fn(),
    listFamilies: jest.fn(),
    updateFamily: jest.fn(),
    archiveFamily: jest.fn(),
    listMembers: jest.fn(),
    findMember: jest.fn(),
    updateMemberWithManagerInvariant: jest.fn(),
    removeMemberWithManagerInvariant: jest.fn(),
    findProfileByInvitationTarget: jest.fn(),
    findMembershipForUser: jest.fn(),
    validateCareScopeMembers: jest.fn().mockResolvedValue(true),
    createInvitation: jest.fn(),
    renewInvitation: jest.fn(),
    transitionInvitation: jest.fn(),
    listPendingInvitations: jest.fn(),
    listSentInvitations: jest.fn(),
    cancelInvitation: jest.fn(),
    resendInvitation: jest.fn(),
    getOrCreateInviteCode: jest.fn(),
    regenerateInviteCode: jest.fn(),
    findJoinPreviewByCode: jest.fn(),
    joinByInviteCode: jest.fn(),
    listJoinRequests: jest.fn(),
    listOwnJoinRequests: jest.fn(),
    approveJoinRequest: jest.fn(),
    rejectJoinRequest: jest.fn(),
    cancelJoinRequest: jest.fn(),
    transferOwnership: jest.fn(),
    listAcceptedFamilyMemberUserIds: jest
      .fn()
      .mockResolvedValue([OWNER_ID, USER_ID]),
    findAcceptedCareManagersInFamily: jest
      .fn()
      .mockResolvedValue([{ id: 'owner-member', userId: OWNER_ID }]),
  };
  const ownerActor = {
    id: 'owner-member',
    userId: OWNER_ID,
    canManageCare: true,
    isHired: false,
    family,
  };
  const access: any = {
    requireAcceptedMember: jest.fn().mockResolvedValue(ownerActor),
    requireCareManager: jest.fn().mockResolvedValue(ownerActor),
    requireFamilyAdmin: jest.fn().mockResolvedValue(ownerActor),
    requireOwner: jest.fn().mockResolvedValue(ownerActor),
    listManagersFor: jest.fn().mockResolvedValue([{ userId: OWNER_ID }]),
  };
  const notifications: any = {
    notifyFamilyEvent: jest.fn().mockResolvedValue([]),
  };
  const realtime: any = {
    revokeFamilyRooms: jest.fn().mockResolvedValue(undefined),
    isUserOnline: jest.fn().mockReturnValue(false),
  };
  return {
    repository,
    access,
    notifications,
    realtime,
    service: new FamiliesService(
      repository as FamiliesRepository,
      access as FamilyAccessService,
      notifications as NotificationsService,
      realtime as RealtimeGateway,
    ),
  };
}

describe('FamiliesService', () => {
  it('returns the accepted care manager created by the family transaction', async () => {
    const { service, repository } = setup();
    repository.createFamilyWithOwner.mockResolvedValue({
      outcome: 'created',
      family,
      membership: {
        ...member,
        userId: OWNER_ID,
        canManageCare: true,
        isHired: true,
        familyLabel: 'caregiver',
      },
    });
    await expect(
      service.createFamily(OWNER_ID, {
        familyName: family.familyName,
        familyLabel: 'caregiver',
      }),
    ).resolves.toMatchObject({
      id: FAMILY_ID,
      membership: {
        isOwner: true,
        canManageCare: true,
        isHired: true,
        status: 'accepted',
      },
    });
  });

  it('rejects family creation when profile has no dateOfBirth or is under 18', async () => {
    const { service, repository } = setup();
    repository.createFamilyWithOwner.mockResolvedValueOnce({
      outcome: 'dob_required',
    });
    await expect(
      service.createFamily(OWNER_ID, {
        familyName: family.familyName,
        familyLabel: 'father',
      }),
    ).rejects.toMatchObject({
      response: { error: { code: 'PROFILE_DATE_OF_BIRTH_REQUIRED' } },
    });

    repository.createFamilyWithOwner.mockResolvedValueOnce({
      outcome: 'minor_forbidden',
    });
    await expect(
      service.createFamily(OWNER_ID, {
        familyName: family.familyName,
        familyLabel: 'son',
      }),
    ).rejects.toMatchObject({
      response: { error: { code: 'MINOR_CANNOT_CREATE_FAMILY' } },
    });
  });

  it('maps member flags per Section 9 and never exposes dateOfBirth of members', async () => {
    const { service, repository } = setup();
    repository.listMembers.mockResolvedValue({
      members: [
        {
          ...member,
          profile: {
            ...member.profile,
            gender: 'female',
            dateOfBirth: MINOR_DOB,
          },
        },
      ],
      total: 1,
    });
    const res = await service.listMembers(OWNER_ID, FAMILY_ID, {
      page: 1,
      limit: 20,
    });
    expect(res.data[0]).toMatchObject({
      id: MEMBER_ID,
      isOwner: false,
      canManageCare: false,
      isCareRecipient: true,
      isMinor: true,
      isHired: false,
      careScopeMemberIds: [],
      locationSharingEnabled: true,
      profile: {
        gender: 'female',
      },
    });
    expect(res.data[0].profile).not.toHaveProperty('dateOfBirth');
    expect(res.data[0]).not.toHaveProperty('role');
  });

  it('adds the kinship word for the caller, and survives a kinship failure', async () => {
    const { repository, access, notifications, realtime } = setup();
    const kinLinks: any = {
      kinshipFor: jest
        .fn()
        .mockResolvedValue(new Map([[MEMBER_ID, 'daughter']])),
    };
    const service = new FamiliesService(
      repository as FamiliesRepository,
      access as FamilyAccessService,
      notifications as NotificationsService,
      realtime as RealtimeGateway,
      kinLinks as KinLinksService,
    );
    repository.listMembers.mockResolvedValue({ members: [member], total: 1 });
    const res = await service.listMembers(OWNER_ID, FAMILY_ID, {
      page: 1,
      limit: 20,
    });
    expect(kinLinks.kinshipFor).toHaveBeenCalledWith(FAMILY_ID, 'owner-member');
    expect(res.data[0].kinship).toBe('daughter');

    kinLinks.kinshipFor.mockRejectedValue(new Error('db down'));
    const fallback = await service.listMembers(OWNER_ID, FAMILY_ID, {
      page: 1,
      limit: 20,
    });
    expect(fallback.data[0].kinship).toBeNull();
  });

  it('hides gender for non-accepted members', async () => {
    const { service, repository } = setup();
    repository.findProfileByInvitationTarget.mockResolvedValue({
      id: USER_ID,
      accountStatus: 'active',
      dateOfBirth: ADULT_DOB,
    });
    repository.findMembershipForUser.mockResolvedValue(null);
    repository.createInvitation.mockResolvedValue({
      ...member,
      status: 'pending',
      acceptedAt: null,
    });
    const invited = await service.createInvitation(OWNER_ID, FAMILY_ID, {
      email: 'u@example.com',
      familyLabel: 'other',
    });
    expect(invited).not.toHaveProperty('ageGroup');
    expect(invited).not.toHaveProperty('isUnder13');
    expect(invited.profile.fullName).not.toBe('User B');
  });

  it('tells the invited user with a family_invitation notification', async () => {
    const { service, repository, notifications } = setup();
    repository.findProfileByInvitationTarget.mockResolvedValue({
      id: USER_ID,
      accountStatus: 'active',
      dateOfBirth: ADULT_DOB,
    });
    repository.findMembershipForUser.mockResolvedValue(null);
    repository.createInvitation.mockResolvedValue({
      ...member,
      status: 'pending',
      acceptedAt: null,
    });
    await service.createInvitation(OWNER_ID, FAMILY_ID, {
      email: 'u@example.com',
      familyLabel: 'other',
    });
    expect(notifications.notifyFamilyEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        familyId: FAMILY_ID,
        senderUserId: OWNER_ID,
        recipientUserIds: [USER_ID],
        type: 'family_invitation',
        metadata: { invitationId: member.id, familyId: FAMILY_ID },
      }),
    );
  });

  it('keeps the invitation when the notice fails', async () => {
    const { service, repository, notifications } = setup();
    notifications.notifyFamilyEvent.mockRejectedValue(new Error('fcm down'));
    repository.findProfileByInvitationTarget.mockResolvedValue({
      id: USER_ID,
      accountStatus: 'active',
      dateOfBirth: ADULT_DOB,
    });
    repository.findMembershipForUser.mockResolvedValue(null);
    repository.createInvitation.mockResolvedValue({
      ...member,
      status: 'pending',
      acceptedAt: null,
    });
    await expect(
      service.createInvitation(OWNER_ID, FAMILY_ID, {
        email: 'u@example.com',
        familyLabel: 'other',
      }),
    ).resolves.toMatchObject({ status: 'pending' });
  });

  it('allows a family admin to update a family', async () => {
    const { service, repository, access } = setup();
    repository.updateFamily.mockResolvedValue({
      ...family,
      familyName: 'Tên mới',
    });
    await expect(
      service.updateFamily(OWNER_ID, FAMILY_ID, { familyName: 'Tên mới' }),
    ).resolves.toMatchObject({ familyName: 'Tên mới' });
    expect(access.requireFamilyAdmin).toHaveBeenCalled();
  });

  it('denies a non-admin family update', async () => {
    const { service, access } = setup();
    access.requireFamilyAdmin.mockRejectedValue(new ForbiddenError());
    await expect(
      service.updateFamily(USER_ID, FAMILY_ID, { familyName: 'Tên mới' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('creates a valid pending invitation with 3-state isCareRecipient', async () => {
    const { service, repository } = setup();
    repository.findProfileByInvitationTarget.mockResolvedValue({
      id: USER_ID,
      accountStatus: 'active',
      dateOfBirth: ADULT_DOB,
    });
    repository.findMembershipForUser.mockResolvedValue(null);
    repository.createInvitation.mockResolvedValue({
      ...member,
      status: 'pending',
      acceptedAt: null,
    });
    await expect(
      service.createInvitation(OWNER_ID, FAMILY_ID, {
        email: 'user@example.com',
        familyLabel: 'husband',
        canManageCare: true,
      }),
    ).resolves.toMatchObject({ status: 'pending' });
    expect(repository.createInvitation).toHaveBeenCalledWith(
      FAMILY_ID,
      USER_ID,
      OWNER_ID,
      expect.objectContaining({
        familyLabel: 'husband',
        canManageCare: true,
        careGrantedBy: OWNER_ID,
        isCareRecipient: false,
        careRecipientSetBy: null, // omitted => auto on accept
      }),
    );
  });

  it('denies inviting yourself', async () => {
    const { service, repository } = setup();
    repository.findProfileByInvitationTarget.mockResolvedValue({
      id: OWNER_ID,
      accountStatus: 'active',
      dateOfBirth: ADULT_DOB,
    });
    await expect(
      service.createInvitation(OWNER_ID, FAMILY_ID, {
        email: 'owner@example.com',
        familyLabel: 'other',
      }),
    ).rejects.toBeInstanceOf(BusinessRuleError);
  });

  it.each([
    ['pending', 'invitation'],
    ['requested', 'join request'],
    ['accepted', 'member'],
  ])('rejects duplicate %s membership state', async (status) => {
    const { service, repository } = setup();
    repository.findProfileByInvitationTarget.mockResolvedValue({
      id: USER_ID,
      accountStatus: 'active',
      dateOfBirth: ADULT_DOB,
    });
    repository.findMembershipForUser.mockResolvedValue({ ...member, status });
    await expect(
      service.createInvitation(OWNER_ID, FAMILY_ID, {
        email: 'user@example.com',
        familyLabel: 'other',
      }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('allows an admin to grant canManageCare or toggle isCareRecipient on an adult member and notifies the family', async () => {
    const { service, repository, notifications } = setup();
    repository.findMember.mockResolvedValue(member);
    repository.updateMemberWithManagerInvariant.mockResolvedValue({
      outcome: 'updated',
      member: { ...member, canManageCare: true, isCareRecipient: true },
    });
    await expect(
      service.updateMember(OWNER_ID, FAMILY_ID, MEMBER_ID, {
        canManageCare: true,
        isCareRecipient: true,
      }),
    ).resolves.toMatchObject({
      canManageCare: true,
      isCareRecipient: true,
    });
    expect(notifications.notifyFamilyEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        familyId: FAMILY_ID,
        type: 'family_role_changed',
        metadata: expect.objectContaining({
          detail: expect.objectContaining({
            actorUserId: OWNER_ID,
            roleBefore: 'member',
            roleAfter: 'care',
            permissionsBefore: [],
            permissionsAfter: expect.arrayContaining([
              'reminders',
              'emergencyAlerts',
            ]),
          }),
        }),
      }),
    );
  });

  it.each([
    'canViewLocation',
    'canApproveMembers',
    'receivesAlerts',
    'canManageZones',
  ])('prevents a manager restoring %s without the owner', async (key) => {
    const s = setup();
    const actor = { ...member, canManageCare: true, family };
    s.access.requireAcceptedMember.mockResolvedValue(actor);
    s.repository.findMember.mockResolvedValue({ ...actor, [key]: false });
    await expect(
      s.service.updateMember(USER_ID, FAMILY_ID, MEMBER_ID, { [key]: true }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(
      s.repository.updateMemberWithManagerInvariant,
    ).not.toHaveBeenCalled();
  });

  it('protects peer managers and the family owner', async () => {
    const s = setup();
    s.access.requireAcceptedMember.mockResolvedValue({
      ...member,
      canManageCare: true,
      family,
    });
    const peer = {
      ...member,
      id: 'peer',
      userId: 'peer-user',
      canManageCare: true,
    };
    s.repository.findMember.mockResolvedValue(peer);
    await expect(
      s.service.updateMember(USER_ID, FAMILY_ID, peer.id, {
        isHired: true,
        careScopeMemberIds: [MEMBER_ID],
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    s.repository.findMember.mockResolvedValue({ ...peer, userId: OWNER_ID });
    await expect(
      s.service.updateMember(USER_ID, FAMILY_ID, peer.id, {
        isCareRecipient: true,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('denies self-toggling isCareRecipient, while allowing non-owner manager to step down from canManageCare', async () => {
    const { service, repository, access } = setup();
    access.requireAcceptedMember.mockResolvedValue({
      id: MEMBER_ID,
      userId: USER_ID,
      canManageCare: true,
      isHired: false,
      family,
    });
    repository.findMember.mockResolvedValue({
      ...member,
      canManageCare: true,
    });

    await expect(
      service.updateMember(USER_ID, FAMILY_ID, MEMBER_ID, {
        isCareRecipient: true,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    repository.updateMemberWithManagerInvariant.mockResolvedValue({
      outcome: 'updated',
      member: { ...member, canManageCare: false },
    });
    await expect(
      service.updateMember(USER_ID, FAMILY_ID, MEMBER_ID, {
        canManageCare: false,
      }),
    ).resolves.toMatchObject({ canManageCare: false });
  });

  it('denies a care recipient from disabling their own locationSharingEnabled', async () => {
    const { service, repository, access } = setup();
    access.requireAcceptedMember.mockResolvedValue({
      id: MEMBER_ID,
      userId: USER_ID,
      canManageCare: false,
      isHired: false,
      family,
    });
    repository.findMember.mockResolvedValue({
      ...member,
      isCareRecipient: true,
    });
    await expect(
      service.updateMember(USER_ID, FAMILY_ID, MEMBER_ID, {
        locationSharingEnabled: false,
      }),
    ).rejects.toMatchObject({
      response: {
        error: { code: 'CARE_RECIPIENT_CANNOT_DISABLE_LOCATION_SHARING' },
      },
    });
  });

  it('lets a plain member toggle their own sharing but not another member', async () => {
    const { service, repository, access } = setup();
    repository.findMember.mockResolvedValue(member);
    await expect(
      service.updateMember(OWNER_ID, FAMILY_ID, MEMBER_ID, {
        locationSharingEnabled: false,
      }),
    ).rejects.toMatchObject({
      response: { error: { code: 'MEMBER_ROLE_CHANGE_DENIED' } },
    });

    access.requireAcceptedMember.mockResolvedValue({
      id: MEMBER_ID,
      userId: USER_ID,
      canManageCare: false,
      isHired: false,
      family,
    });
    repository.updateMemberWithManagerInvariant.mockResolvedValue({
      outcome: 'updated',
      member: { ...member, locationSharingEnabled: false },
    });
    await expect(
      service.updateMember(USER_ID, FAMILY_ID, MEMBER_ID, {
        locationSharingEnabled: false,
      }),
    ).resolves.toMatchObject({ locationSharingEnabled: false });
  });

  it('stops a hired caregiver from relabelling themselves into a full manager', async () => {
    const { service, repository, access } = setup();
    const hired = {
      ...member,
      familyLabel: 'caregiver',
      canManageCare: true,
      isHired: true,
      careScopes: [{ targetMemberId: OTHER_ID }],
    };
    access.requireAcceptedMember.mockResolvedValue({ ...hired, family });
    repository.findMember.mockResolvedValue(hired);
    await expect(
      service.updateMember(USER_ID, FAMILY_ID, MEMBER_ID, {
        familyLabel: 'other',
      }),
    ).rejects.toMatchObject({
      response: { error: { code: 'MEMBER_ROLE_CHANGE_DENIED' } },
    });
    expect(repository.updateMemberWithManagerInvariant).not.toHaveBeenCalled();
  });

  it('removes management rights when an admin relabels a hired caregiver', async () => {
    const { service, repository } = setup();
    repository.findMember.mockResolvedValue({
      ...member,
      familyLabel: 'caregiver',
      canManageCare: true,
      isHired: true,
      careScopes: [{ targetMemberId: OTHER_ID }],
    });
    repository.updateMemberWithManagerInvariant.mockResolvedValue({
      outcome: 'updated',
      member,
    });
    await service.updateMember(OWNER_ID, FAMILY_ID, MEMBER_ID, {
      familyLabel: 'other',
    });
    expect(repository.updateMemberWithManagerInvariant).toHaveBeenCalledWith(
      FAMILY_ID,
      MEMBER_ID,
      expect.objectContaining({
        familyLabel: 'other',
        isHired: false,
        canManageCare: false,
        careGrantedBy: null,
        careScopeMemberIds: [],
      }),
      expect.objectContaining({ actorUserId: OWNER_ID, ownerUserId: OWNER_ID }),
    );
  });

  it('keeps a hired caregiver hired when a new app relabels them with isHired', async () => {
    const { service, repository } = setup();
    repository.findMember.mockResolvedValue({
      ...member,
      familyLabel: 'caregiver',
      canManageCare: true,
      isHired: true,
      careScopes: [{ targetMemberId: OTHER_ID }],
    });
    repository.updateMemberWithManagerInvariant.mockResolvedValue({
      outcome: 'updated',
      member,
    });
    await service.updateMember(OWNER_ID, FAMILY_ID, MEMBER_ID, {
      familyLabel: 'other',
      isHired: true,
    });
    const data = repository.updateMemberWithManagerInvariant.mock.calls[0][2];
    expect(data).toMatchObject({ familyLabel: 'other' });
    expect(data.isHired).toBeUndefined();
    expect(data.careScopeMemberIds).toBeUndefined();
  });

  it('hires an adult with isHired even when the label stays the same', async () => {
    const { service, repository } = setup();
    repository.findMember.mockResolvedValue({
      ...member,
      familyLabel: 'other',
    });
    repository.updateMemberWithManagerInvariant.mockResolvedValue({
      outcome: 'updated',
      member,
    });
    await service.updateMember(OWNER_ID, FAMILY_ID, MEMBER_ID, {
      isHired: true,
      careScopeMemberIds: [OTHER_ID],
    });
    expect(repository.updateMemberWithManagerInvariant).toHaveBeenCalledWith(
      FAMILY_ID,
      MEMBER_ID,
      expect.objectContaining({
        isHired: true,
        canManageCare: true,
        careScopeMemberIds: [OTHER_ID],
      }),
      expect.objectContaining({ actorUserId: OWNER_ID, ownerUserId: OWNER_ID }),
    );
    expect(
      repository.updateMemberWithManagerInvariant.mock.calls[0][2].familyLabel,
    ).toBeUndefined();
  });

  it('refuses isHired for a minor', async () => {
    const { service, repository } = setup();
    repository.findMember.mockResolvedValue({
      ...member,
      profile: { ...member.profile, dateOfBirth: new Date('2015-01-01') },
    });
    await expect(
      service.updateMember(OWNER_ID, FAMILY_ID, MEMBER_ID, {
        isHired: true,
        careScopeMemberIds: [OTHER_ID],
      }),
    ).rejects.toMatchObject({
      response: { error: { code: 'MEMBER_ROLE_CHANGE_DENIED' } },
    });
  });

  it('invites a hired caregiver with any label when isHired is sent', async () => {
    const { service, repository } = setup();
    repository.findProfileByInvitationTarget.mockResolvedValue({
      id: USER_ID,
      accountStatus: 'active',
      dateOfBirth: ADULT_DOB,
    });
    repository.findMembershipForUser.mockResolvedValue(null);
    repository.createInvitation.mockResolvedValue({
      ...member,
      status: 'pending',
      acceptedAt: null,
    });
    await service.createInvitation(OWNER_ID, FAMILY_ID, {
      email: 'user@example.com',
      familyLabel: 'other',
      isHired: true,
      careScopeMemberIds: [OTHER_ID],
    });
    expect(repository.createInvitation).toHaveBeenCalledWith(
      FAMILY_ID,
      USER_ID,
      OWNER_ID,
      expect.objectContaining({
        familyLabel: 'other',
        isHired: true,
        canManageCare: true,
        careScopeMemberIds: [OTHER_ID],
      }),
    );
  });

  it('does not hire a caregiver label when the new app sends isHired false', async () => {
    const { service, repository } = setup();
    repository.findProfileByInvitationTarget.mockResolvedValue({
      id: USER_ID,
      accountStatus: 'active',
      dateOfBirth: ADULT_DOB,
    });
    repository.findMembershipForUser.mockResolvedValue(null);
    repository.createInvitation.mockResolvedValue({
      ...member,
      status: 'pending',
      acceptedAt: null,
    });
    await service.createInvitation(OWNER_ID, FAMILY_ID, {
      email: 'user@example.com',
      familyLabel: 'caregiver',
      isHired: false,
    });
    expect(repository.createInvitation).toHaveBeenCalledWith(
      FAMILY_ID,
      USER_ID,
      OWNER_ID,
      expect.objectContaining({ isHired: false, careScopeMemberIds: [] }),
    );
  });

  it('enforces removal rules: manager cannot remove another manager; hired owner cannot remove care recipient', async () => {
    const { service, repository, access } = setup();
    // Non-owner manager trying to remove another manager
    access.requireFamilyAdmin.mockResolvedValueOnce({
      id: 'mgr-2',
      userId: USER_ID,
      canManageCare: true,
      isHired: false,
      family,
    });
    repository.findMember.mockResolvedValueOnce({
      ...member,
      id: 'mgr-3',
      userId: OTHER_ID,
      canManageCare: true,
    });
    await expect(
      service.removeMember(USER_ID, FAMILY_ID, 'mgr-3'),
    ).rejects.toBeInstanceOf(ForbiddenError);

    // Hired owner trying to remove a care recipient
    access.requireFamilyAdmin.mockResolvedValueOnce({
      id: 'owner-member',
      userId: OWNER_ID,
      canManageCare: true,
      isHired: true,
      family,
    });
    repository.findMember.mockResolvedValueOnce({
      ...member,
      isCareRecipient: true,
    });
    await expect(
      service.removeMember(OWNER_ID, FAMILY_ID, MEMBER_ID),
    ).rejects.toMatchObject({
      response: {
        error: { code: 'HIRED_OWNER_CANNOT_REMOVE_CARE_RECIPIENT' },
      },
    });
  });
});

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);

describe('FamiliesService invitations and join requests', () => {
  it.each([true, false])(
    'only notifies the invited user when resend is outside cooldown (%s)',
    async (notify) => {
      const s = setup();
      s.repository.resendInvitation.mockResolvedValue({
        outcome: 'resent',
        member: { ...member, status: 'pending' },
        notify,
      });
      await s.service.resendInvitation(OWNER_ID, FAMILY_ID, MEMBER_ID);
      expect(s.notifications.notifyFamilyEvent).toHaveBeenCalledTimes(
        notify ? 1 : 0,
      );
      if (notify)
        expect(s.notifications.notifyFamilyEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            senderUserId: OWNER_ID,
            recipientUserIds: [USER_ID],
            type: 'family_invitation',
            metadata: { invitationId: MEMBER_ID, familyId: FAMILY_ID },
          }),
        );
    },
  );
  it('renews a pending invitation that has expired', async () => {
    const s = setup();
    s.repository.findProfileByInvitationTarget.mockResolvedValue({
      id: USER_ID,
      accountStatus: 'active',
      dateOfBirth: ADULT_DOB,
    });
    s.repository.findMembershipForUser.mockResolvedValue({
      ...member,
      status: 'pending',
      invitedAt: daysAgo(8),
    });
    s.repository.renewInvitation.mockResolvedValue({
      ...member,
      status: 'pending',
      invitedAt: new Date(),
    });
    await expect(
      s.service.createInvitation(OWNER_ID, FAMILY_ID, {
        email: 'u@example.com',
        familyLabel: 'other',
      }),
    ).resolves.toMatchObject({ status: 'pending', isExpired: false });
    expect(s.repository.renewInvitation).toHaveBeenCalled();
  });

  it('maps missing dateOfBirth on acceptInvitation to PROFILE_DATE_OF_BIRTH_REQUIRED', async () => {
    const s = setup();
    s.repository.transitionInvitation.mockResolvedValue({
      outcome: 'dob_required',
    });
    await expect(
      s.service.acceptInvitation(USER_ID, MEMBER_ID),
    ).rejects.toMatchObject({
      response: { error: { code: 'PROFILE_DATE_OF_BIRTH_REQUIRED' } },
    });
  });

  it('returns join preview for a live code and 404 for invalid/expired code', async () => {
    const s = setup();
    s.repository.findJoinPreviewByCode.mockResolvedValueOnce({
      familyId: FAMILY_ID,
      familyName: family.familyName,
      avatarUrl: null,
      memberCount: 3,
      owner: {
        userId: OWNER_ID,
        fullName: 'Chủ Nhóm',
        displayName: 'Ba',
        avatarUrl: null,
      },
    });
    await expect(s.service.getJoinPreview(' abcd2345 ')).resolves.toMatchObject(
      {
        familyId: FAMILY_ID,
        memberCount: 3,
      },
    );
    expect(s.repository.findJoinPreviewByCode).toHaveBeenCalledWith('ABCD2345');

    s.repository.findJoinPreviewByCode.mockResolvedValueOnce(null);
    await expect(s.service.getJoinPreview('NOPE2345')).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('requests to join by code (status = requested) and notifies family admins', async () => {
    const s = setup();
    s.repository.joinByInviteCode.mockResolvedValue({
      outcome: 'requested',
      family,
      membership: { ...member, status: 'requested', familyLabel: 'daughter' },
      adminUserIds: [OWNER_ID],
    });
    await expect(
      s.service.joinByCode(USER_ID, {
        code: '  abcd2345 ',
        familyLabel: 'daughter',
      }),
    ).resolves.toMatchObject({
      id: FAMILY_ID,
      membership: { status: 'requested', familyLabel: 'daughter' },
    });
    expect(s.notifications.notifyFamilyEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        familyId: FAMILY_ID,
        recipientUserIds: [OWNER_ID],
        type: 'family_join_request',
      }),
    );
  });

  it('lists join requests with isMinor and isSenior hints without exposing dateOfBirth', async () => {
    const s = setup();
    s.repository.listJoinRequests.mockResolvedValue({
      requests: [
        {
          ...member,
          status: 'requested',
          profile: { ...member.profile, dateOfBirth: SENIOR_DOB },
        },
      ],
      total: 1,
    });
    const res = await s.service.listJoinRequests(OWNER_ID, FAMILY_ID, {
      page: 1,
      limit: 20,
    });
    expect(res.data[0]).toMatchObject({
      id: MEMBER_ID,
      status: 'requested',
      isMinor: false,
      isSenior: true,
    });
    expect(res.data[0].profile).not.toHaveProperty('dateOfBirth');
  });

  it('approves and rejects join requests and notifies the requester', async () => {
    const s = setup();
    s.repository.approveJoinRequest.mockResolvedValue({
      outcome: 'approved',
      memberCount: 4,
      member: { ...member, status: 'accepted', isCareRecipient: true },
    });
    await expect(
      s.service.approveJoinRequest(OWNER_ID, FAMILY_ID, MEMBER_ID, {
        isCareRecipient: true,
      }),
    ).resolves.toMatchObject({ status: 'accepted', isCareRecipient: true });
    expect(s.notifications.notifyFamilyEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserIds: [USER_ID],
        type: 'family_join_request_processed',
        metadata: expect.objectContaining({
          decision: 'approved',
          detail: expect.objectContaining({
            familyName: 'Gia đình An',
            memberName: 'User B',
            memberCount: 4,
            roleAfter: 'member',
          }),
        }),
      }),
    );

    s.repository.rejectJoinRequest.mockResolvedValue({
      outcome: 'rejected',
      member: {
        ...member,
        status: 'rejected',
        joinInviteCode: 'OLD123',
        joinRejectionReason: 'Không đúng nhóm',
      },
    });
    await expect(
      s.service.rejectJoinRequest(
        OWNER_ID,
        FAMILY_ID,
        MEMBER_ID,
        'Không đúng nhóm',
      ),
    ).resolves.toMatchObject({ status: 'rejected' });
    expect(s.notifications.notifyFamilyEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          detail: expect.objectContaining({
            inviteCode: 'OLD123',
            note: 'Không đúng nhóm',
          }),
        }),
      }),
    );
  });
});

describe('FamiliesService "là gì của ai" links (PR 5)', () => {
  function withKin() {
    const base = setup();
    const kinLinks = {
      validateSpec: jest.fn().mockResolvedValue('owner-member'),
      proposeForNewMember: jest.fn().mockResolvedValue(undefined),
      confirmForNewMember: jest.fn().mockResolvedValue(1),
      dropForNewMember: jest.fn().mockResolvedValue(undefined),
    };
    const service = new FamiliesService(
      base.repository as FamiliesRepository,
      base.access as FamilyAccessService,
      base.notifications as NotificationsService,
      base.realtime as RealtimeGateway,
      kinLinks as unknown as KinLinksService,
    );
    return { ...base, service, kinLinks };
  }

  it('an invitation carries its link, checked before saving', async () => {
    const s = withKin();
    s.repository.findProfileByInvitationTarget.mockResolvedValue({
      id: USER_ID,
      accountStatus: 'active',
      dateOfBirth: ADULT_DOB,
    });
    s.repository.findMembershipForUser.mockResolvedValue(null);
    s.repository.createInvitation.mockResolvedValue({
      ...member,
      status: 'pending',
      acceptedAt: null,
    });
    await s.service.createInvitation(OWNER_ID, FAMILY_ID, {
      email: 'u@example.com',
      familyLabel: 'father',
      kinLink: { relation: 'parent' },
    });
    expect(s.kinLinks.validateSpec).toHaveBeenCalledWith(
      FAMILY_ID,
      { relation: 'parent' },
      expect.objectContaining({ ownerOnly: false }),
    );
    expect(s.kinLinks.proposeForNewMember).toHaveBeenCalledWith(
      FAMILY_ID,
      OWNER_ID,
      MEMBER_ID,
      { relation: 'parent' },
      'owner-member',
    );

    // A bad link stops the invitation before anything is saved.
    s.kinLinks.validateSpec.mockRejectedValueOnce(new Error('too many'));
    s.repository.createInvitation.mockClear();
    await expect(
      s.service.createInvitation(OWNER_ID, FAMILY_ID, {
        email: 'u@example.com',
        familyLabel: 'father',
        kinLink: { relation: 'parent' },
      }),
    ).rejects.toThrow('too many');
    expect(s.repository.createInvitation).not.toHaveBeenCalled();
  });

  it('accepting brings the link into force; refusing drops it', async () => {
    const s = withKin();
    s.repository.transitionInvitation.mockResolvedValue({
      outcome: 'updated',
      membership: { ...member, status: 'accepted', isHired: false },
    });
    await s.service.acceptInvitation(USER_ID, MEMBER_ID);
    expect(s.kinLinks.confirmForNewMember).toHaveBeenCalledWith(
      FAMILY_ID,
      MEMBER_ID,
      USER_ID,
    );
    await s.service.rejectInvitation(USER_ID, MEMBER_ID);
    expect(s.kinLinks.dropForNewMember).toHaveBeenCalledWith(MEMBER_ID);
  });

  it('a join request may only point at the owner, and never blocks the request', async () => {
    const s = withKin();
    s.kinLinks.validateSpec.mockRejectedValue(new Error('owner only'));
    s.repository.joinByInviteCode.mockResolvedValue({
      outcome: 'requested',
      family: { id: FAMILY_ID, familyName: 'Nhà', ownerUserId: OWNER_ID },
      membership: { ...member, status: 'pending' },
      adminUserIds: [],
    });
    await expect(
      s.service.joinByCode(USER_ID, {
        code: 'abcd2345',
        familyLabel: 'son',
        kinLink: { relation: 'child', memberId: OTHER_ID },
      }),
    ).resolves.toBeDefined();
    expect(s.kinLinks.validateSpec).toHaveBeenCalledWith(
      FAMILY_ID,
      expect.anything(),
      { ownerUserId: OWNER_ID, ownerOnly: true },
    );
    expect(s.kinLinks.proposeForNewMember).not.toHaveBeenCalled();
  });

  it('approval applies the admin choice; a hired caregiver gets no link', async () => {
    const s = withKin();
    s.repository.approveJoinRequest.mockResolvedValue({
      outcome: 'approved',
      member: { ...member, status: 'accepted', isHired: false },
    });
    await s.service.approveJoinRequest(OWNER_ID, FAMILY_ID, MEMBER_ID, {
      kinLink: { relation: 'spouse' },
    });
    expect(s.kinLinks.proposeForNewMember).toHaveBeenCalled();
    expect(s.kinLinks.confirmForNewMember).toHaveBeenCalledWith(
      FAMILY_ID,
      MEMBER_ID,
      OWNER_ID,
    );

    s.kinLinks.confirmForNewMember.mockClear();
    s.repository.approveJoinRequest.mockResolvedValue({
      outcome: 'approved',
      member: { ...member, status: 'accepted', isHired: true },
    });
    await s.service.approveJoinRequest(OWNER_ID, FAMILY_ID, MEMBER_ID, {});
    expect(s.kinLinks.dropForNewMember).toHaveBeenCalledWith(MEMBER_ID);
    expect(s.kinLinks.confirmForNewMember).not.toHaveBeenCalled();
  });
});

describe('FamiliesService leave and transfer ownership', () => {
  it('sends high-priority notification to all managers when a care recipient leaves', async () => {
    const s = setup();
    s.access.requireAcceptedMember.mockResolvedValue({
      id: MEMBER_ID,
      userId: USER_ID,
      isCareRecipient: true,
      profile: { dateOfBirth: SENIOR_DOB, fullName: 'Bà Nội' },
      family,
    });
    s.repository.removeMemberWithManagerInvariant.mockResolvedValue({
      outcome: 'removed',
    });

    await expect(
      s.service.leaveFamily(USER_ID, FAMILY_ID),
    ).resolves.toBeUndefined();
    expect(s.notifications.notifyFamilyEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        familyId: FAMILY_ID,
        recipientUserIds: [OWNER_ID],
        type: 'care_recipient_left',
        metadata: expect.objectContaining({
          memberId: MEMBER_ID,
          priority: 'normal',
        }),
      }),
    );
  });

  it('forbids a minor (< 18) from leaving', async () => {
    const s = setup();
    s.access.requireAcceptedMember.mockResolvedValue({
      id: MEMBER_ID,
      userId: USER_ID,
      isCareRecipient: false,
      profile: { dateOfBirth: MINOR_DOB },
      family,
    });
    await expect(
      s.service.leaveFamily(USER_ID, FAMILY_ID),
    ).rejects.toMatchObject({
      response: { error: { code: 'CHILD_CANNOT_LEAVE_FAMILY' } },
    });
  });

  it('transfers ownership to an adult and notifies the family', async () => {
    const s = setup();
    s.repository.transferOwnership.mockResolvedValue({
      outcome: 'transferred',
      family: { ...family, ownerUserId: USER_ID },
    });
    await expect(
      s.service.transferOwnership(OWNER_ID, FAMILY_ID, { memberId: MEMBER_ID }),
    ).resolves.toMatchObject({ ownerUserId: USER_ID });
    expect(s.notifications.notifyFamilyEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        familyId: FAMILY_ID,
        type: 'family_role_changed',
      }),
    );
  });
});

describe('FamiliesService realtime revocation', () => {
  it('takes a removed member out of the family rooms', async () => {
    const s = setup();
    s.repository.findMember.mockResolvedValue(member);
    s.repository.removeMemberWithManagerInvariant.mockResolvedValue({
      outcome: 'removed',
    });

    await s.service.removeMember(OWNER_ID, FAMILY_ID, MEMBER_ID);

    expect(s.realtime.revokeFamilyRooms).toHaveBeenCalledWith(
      member.userId,
      FAMILY_ID,
    );
  });

  it('does not revoke when the removal was refused', async () => {
    const s = setup();
    s.repository.findMember.mockResolvedValue(member);
    s.repository.removeMemberWithManagerInvariant.mockResolvedValue({
      outcome: 'last_manager',
    });

    await expect(
      s.service.removeMember(OWNER_ID, FAMILY_ID, MEMBER_ID),
    ).rejects.toBeDefined();
    expect(s.realtime.revokeFamilyRooms).not.toHaveBeenCalled();
  });

  it('a realtime failure does not fail leaving the family', async () => {
    const s = setup();
    s.access.requireAcceptedMember.mockResolvedValue({
      id: MEMBER_ID,
      userId: USER_ID,
      isCareRecipient: false,
      profile: { dateOfBirth: null },
      family,
    });
    s.repository.removeMemberWithManagerInvariant.mockResolvedValue({
      outcome: 'removed',
    });
    s.realtime.revokeFamilyRooms.mockRejectedValue(new Error('socket down'));

    await expect(
      s.service.leaveFamily(USER_ID, FAMILY_ID),
    ).resolves.toBeUndefined();
    expect(s.realtime.revokeFamilyRooms).toHaveBeenCalledWith(
      USER_ID,
      FAMILY_ID,
    );
  });
});

describe('FamiliesService: Figma family gaps', () => {
  it('takes a code joiner in at once when the family needs no approval', async () => {
    const s = setup();
    s.repository.joinByInviteCode.mockResolvedValue({
      outcome: 'requested',
      family: { ...family, requireApproval: false },
      membership: { ...member, status: 'requested' },
      adminUserIds: [OWNER_ID],
    });
    s.repository.approveJoinRequest.mockResolvedValue({
      outcome: 'approved',
      member: { ...member, status: 'accepted' },
    });
    const joined = await s.service.joinByCode(USER_ID, {
      code: 'ABC234',
      familyLabel: 'daughter',
      message: 'Con là Lan',
      source: 'qr',
    });
    expect(joined).toMatchObject({
      autoApproved: true,
      membership: { status: 'accepted' },
    });
    expect(s.repository.approveJoinRequest).toHaveBeenCalledWith(
      FAMILY_ID,
      MEMBER_ID,
      OWNER_ID,
      {},
    );
    // No "please approve" notice to admins; the joiner hears they are in.
    expect(s.notifications.notifyFamilyEvent).toHaveBeenCalledTimes(1);
    expect(s.notifications.notifyFamilyEvent.mock.calls[0][0]).toMatchObject({
      recipientUserIds: [USER_ID],
      type: 'family_join_request_processed',
    });
  });

  it('keeps asking for approval by default', async () => {
    const s = setup();
    s.repository.joinByInviteCode.mockResolvedValue({
      outcome: 'requested',
      family: { ...family, requireApproval: true },
      membership: { ...member, status: 'requested' },
      adminUserIds: [OWNER_ID],
    });
    const joined = await s.service.joinByCode(USER_ID, {
      code: 'ABC234',
      familyLabel: 'daughter',
    });
    expect(joined).toMatchObject({ autoApproved: false });
    expect(s.repository.approveJoinRequest).not.toHaveBeenCalled();
  });

  it("shows the requester's note and how they found the code", async () => {
    const s = setup();
    s.repository.listJoinRequests.mockResolvedValue({
      requests: [
        {
          ...member,
          status: 'requested',
          joinMessage: 'Con là Lan',
          joinSource: 'qr',
        },
      ],
      total: 1,
    });
    const { data } = await s.service.listJoinRequests(OWNER_ID, FAMILY_ID, {
      page: 1,
      limit: 20,
    });
    expect(data[0]).toMatchObject({ message: 'Con là Lan', source: 'qr' });
  });

  it('a manager without "Duyệt thành viên" cannot decide requests', async () => {
    const s = setup();
    s.access.requireFamilyAdmin.mockResolvedValue({
      id: 'm2',
      userId: OTHER_ID,
      canManageCare: true,
      canApproveMembers: false,
      isHired: false,
      family,
    });
    await expect(
      s.service.approveJoinRequest(OTHER_ID, FAMILY_ID, MEMBER_ID, {}),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      s.service.listJoinRequests(OTHER_ID, FAMILY_ID, { page: 1, limit: 20 }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(s.repository.approveJoinRequest).not.toHaveBeenCalled();
  });

  it('switches a manager permission off and back on', async () => {
    const s = setup();
    s.repository.findMember.mockResolvedValue({
      ...member,
      canManageCare: true,
    });
    s.repository.updateMemberWithManagerInvariant.mockResolvedValue({
      outcome: 'updated',
      member: { ...member, canManageCare: true, receivesAlerts: false },
    });
    const updated = await s.service.updateMember(
      OWNER_ID,
      FAMILY_ID,
      MEMBER_ID,
      { receivesAlerts: false, canManageZones: true },
    );
    expect(
      s.repository.updateMemberWithManagerInvariant.mock.calls[0][2],
    ).toMatchObject({ receivesAlerts: false, canManageZones: null });
    expect(updated.permissions).toEqual({
      canViewLocation: true,
      receivesAlerts: false,
      canApproveMembers: true,
      canManageZones: true,
    });
  });

  it("the owner's permissions cannot be narrowed", async () => {
    const s = setup();
    s.repository.findMember.mockResolvedValue({
      ...member,
      userId: OWNER_ID,
      canManageCare: true,
    });
    await expect(
      s.service.updateMember(OWNER_ID, FAMILY_ID, MEMBER_ID, {
        canViewLocation: false,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('reports the main family and under-13 members', async () => {
    const s = setup();
    s.repository.listFamilies.mockResolvedValue({
      memberships: [
        {
          ...member,
          isPrimary: true,
          family,
          profile: { dateOfBirth: ADULT_DOB },
        },
      ],
      total: 1,
    });
    const { data } = await s.service.listFamilies(USER_ID, {
      page: 1,
      limit: 20,
    });
    expect(data[0]).toMatchObject({ isPrimary: true, requireApproval: true });
    s.repository.listMembers.mockResolvedValue({
      members: [
        { ...member, profile: { ...member.profile, dateOfBirth: MINOR_DOB } },
      ],
      total: 1,
    });
    const members = await s.service.listMembers(OWNER_ID, FAMILY_ID, {
      page: 1,
      limit: 20,
    });
    expect(members.data[0]).toMatchObject({ isUnder13: true, isMinor: true });
  });

  it('sets the main family and brings back an archived one', async () => {
    const s = setup();
    s.repository.setPrimaryFamily = jest.fn().mockResolvedValue(true);
    await expect(
      s.service.setPrimaryFamily(USER_ID, FAMILY_ID),
    ).resolves.toEqual({ familyId: FAMILY_ID, isPrimary: true });
    s.repository.unarchiveFamily = jest.fn().mockResolvedValue(null);
    await expect(
      s.service.unarchiveFamily(USER_ID, FAMILY_ID),
    ).rejects.toBeInstanceOf(NotFoundError);
    s.repository.unarchiveFamily.mockResolvedValue(family);
    await expect(
      s.service.unarchiveFamily(OWNER_ID, FAMILY_ID),
    ).resolves.toMatchObject({ id: FAMILY_ID, status: 'active' });
  });

  it.each([
    [{ phoneNumber: '+84912345678' }, '***5678', null],
    [{ email: 'minh@example.com' }, null, 'mi***@example.com'],
    [{ email: 'u@example.com' }, null, '***@example.com'],
  ] as const)(
    'keeps only a masked hint for the entered target %j',
    async (target, phone, email) => {
      const { service, repository } = setup();
      repository.findProfileByInvitationTarget.mockResolvedValue({
        id: USER_ID,
        accountStatus: 'active',
        dateOfBirth: ADULT_DOB,
      });
      repository.findMembershipForUser.mockResolvedValue(null);
      repository.createInvitation.mockImplementation(
        (_family: string, _user: string, _actor: string, data: object) =>
          Promise.resolve({
            ...member,
            ...data,
            status: 'pending',
            acceptedAt: null,
            profile: {
              ...member.profile,
              phoneNumber: '+84999999999',
              email: 'private@example.org',
            },
          }),
      );
      const result = await service.createInvitation(OWNER_ID, FAMILY_ID, {
        ...target,
        familyLabel: 'other',
      });
      expect(repository.createInvitation).toHaveBeenCalledWith(
        FAMILY_ID,
        USER_ID,
        OWNER_ID,
        expect.objectContaining({
          invitationPhoneHint: phone,
          invitationEmailHint: email,
        }),
      );
      expect(result).toMatchObject({ phone, email });
      expect(JSON.stringify(result)).not.toContain('private@example.org');
      expect(JSON.stringify(result)).not.toContain('+84999999999');
    },
  );

  it('lists the original masked channel even when profile details change', async () => {
    const { service, repository } = setup();
    repository.listSentInvitations.mockResolvedValue({
      invitations: [
        {
          ...member,
          status: 'pending',
          inviter: null,
          invitationPhoneHint: '***5678',
          invitationEmailHint: null,
          profile: {
            ...member.profile,
            phoneNumber: '+84999999999',
            email: 'private@example.org',
          },
        },
      ],
      total: 1,
    });
    const { data } = await service.listSentInvitations(OWNER_ID, FAMILY_ID, {
      page: 1,
      limit: 20,
    });
    expect(data[0]).toMatchObject({
      phone: '***5678',
      email: null,
      profile: { fullName: null },
    });
    expect(JSON.stringify(data[0])).not.toContain('private@example.org');
    expect(JSON.stringify(data[0])).not.toContain('+84999999999');
  });

  it('does not reveal private contact details of pending members', async () => {
    const s = setup();
    s.repository.listSentInvitations.mockResolvedValue({
      invitations: [
        {
          ...member,
          status: 'pending',
          inviter: null,
          profile: {
            ...member.profile,
            phoneNumber: '+84901234567',
            email: null,
          },
        },
      ],
      total: 1,
    });
    const { data } = await s.service.listSentInvitations(OWNER_ID, FAMILY_ID, {
      page: 1,
      limit: 20,
    });
    expect(data[0]).toMatchObject({ phone: null, email: null });
  });
});
