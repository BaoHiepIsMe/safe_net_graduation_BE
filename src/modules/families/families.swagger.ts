import { kinLinkSpecDoc } from './kin-links.swagger';
import { KINSHIP_CODES } from './kinship/kinship.codes';
import { successSchema } from '../../common/swagger/api-docs';
import { FAMILY_LABELS } from './families.constants';

const nullableString = { type: 'string', nullable: true };
const dateTime = { type: 'string', format: 'date-time', nullable: true };
const uuidArray = {
  type: 'array',
  items: { type: 'string', format: 'uuid' },
};
const label = {
  type: 'string',
  enum: [...FAMILY_LABELS],
  description: 'App cũ đọc nhãn chưa biết (ông nội, cô, con rể…) như "other"',
};

const permissionsDoc = {
  type: 'object',
  description:
    'Quyền quản lý chi tiết (02.9), đã tính: chủ nhóm luôn đủ; người khác cần canManageCare và quyền không bị tắt',
  required: [
    'canViewLocation',
    'receivesAlerts',
    'canApproveMembers',
    'canManageZones',
  ],
  properties: {
    canViewLocation: { type: 'boolean' },
    receivesAlerts: {
      type: 'boolean',
      description: 'Vùng an toàn, nhắc nhở bị bỏ lỡ. SOS và té ngã luôn gửi',
    },
    canApproveMembers: { type: 'boolean' },
    canManageZones: { type: 'boolean' },
  },
};

export const familyDataSchema = {
  type: 'object',
  required: [
    'id',
    'familyName',
    'ownerUserId',
    'avatarUrl',
    'status',
    'createdAt',
    'updatedAt',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    familyName: { type: 'string', example: 'Gia đình Nguyễn' },
    ownerUserId: { type: 'string', format: 'uuid' },
    avatarUrl: nullableString,
    status: { type: 'string', enum: ['active', 'archived'] },
    requireApproval: {
      type: 'boolean',
      description: 'false: vào bằng mã được nhận ngay, không cần duyệt',
    },
    createdAt: dateTime,
    updatedAt: dateTime,
    isPrimary: {
      type: 'boolean',
      description: 'Gia đình chính của người gọi (mở đầu tiên)',
    },
    permissions: permissionsDoc,
    memberId: {
      type: 'string',
      format: 'uuid',
      description: "The caller's own membership id in this family.",
    },
    familyLabel: label,
    isOwner: { type: 'boolean' },
    canManageCare: { type: 'boolean' },
    isCareRecipient: { type: 'boolean' },
    isMinor: { type: 'boolean' },
    isHired: { type: 'boolean' },
    careScopeMemberIds: uuidArray,
  },
};

export const familyMemberDataSchema = {
  type: 'object',
  required: [
    'id',
    'familyId',
    'userId',
    'familyLabel',
    'status',
    'isOwner',
    'canManageCare',
    'isCareRecipient',
    'isMinor',
    'ageGroup',
    'isHired',
    'careScopeMemberIds',
    'locationSharingEnabled',
    'profile',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    familyId: { type: 'string', format: 'uuid' },
    userId: { type: 'string', format: 'uuid' },
    familyLabel: label,
    displayName: nullableString,
    status: {
      type: 'string',
      enum: ['pending', 'requested', 'accepted', 'rejected', 'removed'],
    },
    kinship: {
      type: 'string',
      nullable: true,
      enum: [...KINSHIP_CODES, 'conflict', 'unknown', null],
      description:
        'Danh xưng của thành viên này với người gọi (chỉ ở GET thành viên). null: chính người gọi, người chăm sóc thuê, hoặc chưa tính được. conflict/unknown: chỉ hiện tên',
    },
    isOwner: { type: 'boolean' },
    canManageCare: { type: 'boolean' },
    isCareRecipient: { type: 'boolean' },
    isMinor: { type: 'boolean' },
    isUnder13: { type: 'boolean', description: 'Dưới 13 tuổi (trẻ em nhỏ)' },
    ageGroup: { type: 'string', enum: ['child', 'adult', 'senior'] },
    permissions: permissionsDoc,
    isHired: { type: 'boolean' },
    careScopeMemberIds: uuidArray,
    locationSharingEnabled: { type: 'boolean' },
    invitedAt: dateTime,
    acceptedAt: dateTime,
    createdAt: dateTime,
    updatedAt: dateTime,
    profile: {
      type: 'object',
      required: ['id', 'fullName', 'avatarUrl', 'gender'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        fullName: nullableString,
        avatarUrl: nullableString,
        gender: {
          type: 'string',
          enum: ['male', 'female', 'other'],
          nullable: true,
          description: 'null khi thành viên chưa chấp nhận lời mời',
        },
      },
    },
  },
};

export const pendingInvitationDataSchema = {
  type: 'object',
  required: [
    'id',
    'familyLabel',
    'canManageCare',
    'isCareRecipient',
    'isMinor',
    'isHired',
    'careScopeMemberIds',
    'careManagers',
    'family',
    'invitedBy',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    familyLabel: label,
    displayName: nullableString,
    canManageCare: { type: 'boolean' },
    isCareRecipient: { type: 'boolean' },
    isMinor: { type: 'boolean' },
    isHired: { type: 'boolean' },
    careScopeMemberIds: uuidArray,
    careManagers: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          userId: { type: 'string', format: 'uuid' },
          familyLabel: label,
          displayName: nullableString,
          isHired: { type: 'boolean' },
          fullName: nullableString,
          avatarUrl: nullableString,
        },
      },
    },
    invitedAt: dateTime,
    expiresAt: dateTime,
    family: {
      ...familyDataSchema,
      properties: {
        ...familyDataSchema.properties,
        memberCount: { type: 'integer', description: 'Số thành viên hiện có' },
      },
    },
    invitedBy: {
      type: 'object',
      nullable: true,
      properties: {
        id: { type: 'string', format: 'uuid' },
        fullName: nullableString,
        avatarUrl: nullableString,
      },
    },
  },
};

export function paginatedSuccessSchema(itemSchema: Record<string, unknown>) {
  return {
    type: 'object',
    required: ['success', 'data', 'pagination'],
    properties: {
      success: { type: 'boolean', example: true },
      message: { type: 'string' },
      data: { type: 'array', items: itemSchema },
      pagination: {
        type: 'object',
        required: ['page', 'limit', 'total', 'totalPages'],
        properties: {
          page: { type: 'integer', minimum: 1 },
          limit: { type: 'integer', minimum: 1, maximum: 100 },
          total: { type: 'integer', minimum: 0 },
          totalPages: { type: 'integer', minimum: 0 },
        },
      },
    },
  };
}

export const familySuccessSchema = successSchema(familyDataSchema);
export const familyMemberSuccessSchema = successSchema(familyMemberDataSchema);
export const createFamilySuccessSchema = successSchema({
  ...familyDataSchema,
  required: [...familyDataSchema.required, 'membership'],
  properties: {
    ...familyDataSchema.properties,
    membership: familyMemberDataSchema,
    requestedAt: dateTime,
    expiresAt: dateTime,
  },
});

export const createFamilyBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['familyName', 'familyLabel'],
  properties: {
    familyName: { type: 'string', minLength: 2, maxLength: 100 },
    avatarUrl: { type: 'string', format: 'uri', nullable: true },
    familyLabel: label,
    displayName: { type: 'string', minLength: 1, maxLength: 100 },
    isHired: {
      type: 'boolean',
      description:
        'Người chăm sóc thuê. Bỏ trống thì theo nhãn (familyLabel = caregiver), như app cũ',
    },
  },
};

export const updateFamilyBodySchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    familyName: { type: 'string', minLength: 2, maxLength: 100 },
    avatarUrl: { type: 'string', format: 'uri', nullable: true },
    requireApproval: {
      type: 'boolean',
      description: 'Cần quản lý duyệt khi vào bằng mã (mặc định true)',
    },
  },
};

export const createInvitationBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['familyLabel'],
  properties: {
    email: { type: 'string', format: 'email' },
    phoneNumber: { type: 'string' },
    familyLabel: label,
    displayName: { type: 'string', minLength: 1, maxLength: 100 },
    canManageCare: { type: 'boolean' },
    isCareRecipient: {
      type: 'boolean',
      description:
        'Bỏ trống để tự theo tuổi khi nhận lời mời (từ 60 tuổi -> true)',
    },
    isHired: {
      type: 'boolean',
      description:
        'Người chăm sóc thuê. Bỏ trống thì theo nhãn (familyLabel = caregiver), như app cũ',
    },
    kinLink: kinLinkSpecDoc,
    careScopeMemberIds: {
      type: 'array',
      items: { type: 'string', format: 'uuid' },
      minItems: 1,
      description: 'Bắt buộc khi là người chăm sóc thuê (isHired)',
    },
  },
  oneOf: [{ required: ['email'] }, { required: ['phoneNumber'] }],
};

export const updateFamilyMemberBodySchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    familyLabel: label,
    displayName: { type: 'string', nullable: true, maxLength: 100 },
    canManageCare: { type: 'boolean' },
    isCareRecipient: { type: 'boolean' },
    isHired: {
      type: 'boolean',
      description:
        'Người chăm sóc thuê. Bỏ trống thì theo nhãn (familyLabel = caregiver), như app cũ',
    },
    careScopeMemberIds: {
      type: 'array',
      items: { type: 'string', format: 'uuid' },
      minItems: 1,
    },
    locationSharingEnabled: { type: 'boolean' },
    canViewLocation: {
      type: 'boolean',
      description: 'Quản lý: tắt để không xem vị trí người khác',
    },
    receivesAlerts: {
      type: 'boolean',
      description: 'Quản lý: tắt cảnh báo vùng an toàn và nhắc nhở bị bỏ lỡ',
    },
    canApproveMembers: { type: 'boolean' },
    canManageZones: { type: 'boolean' },
  },
};

export const approveJoinRequestBodySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    familyLabel: label,
    displayName: { type: 'string', nullable: true, maxLength: 100 },
    canManageCare: { type: 'boolean' },
    isCareRecipient: {
      type: 'boolean',
      description: 'Bỏ trống để tự theo tuổi (từ 60 tuổi -> true)',
    },
    isHired: {
      type: 'boolean',
      description:
        'Người chăm sóc thuê. Bỏ trống thì theo nhãn (familyLabel = caregiver), như app cũ',
    },
    kinLink: kinLinkSpecDoc,
    careScopeMemberIds: {
      type: 'array',
      items: { type: 'string', format: 'uuid' },
      minItems: 1,
      description: 'Bắt buộc khi là người chăm sóc thuê (isHired)',
    },
  },
};

const inviteCodeDataSchema = {
  type: 'object',
  required: ['code', 'expiresAt'],
  properties: {
    code: { type: 'string', minLength: 8, maxLength: 8, example: 'K7M2QX9P' },
    expiresAt: { type: 'string', format: 'date-time' },
  },
};
export const inviteCodeSuccessSchema = successSchema(inviteCodeDataSchema);

export const joinPreviewDataSchema = {
  type: 'object',
  required: ['familyId', 'familyName', 'avatarUrl', 'memberCount', 'owner'],
  properties: {
    familyId: { type: 'string', format: 'uuid' },
    familyName: { type: 'string' },
    avatarUrl: nullableString,
    memberCount: { type: 'integer', minimum: 1 },
    members: {
      type: 'array',
      maxItems: 5,
      description: 'Vài thành viên đầu tiên cho dãy ảnh đại diện (01.12)',
      items: {
        type: 'object',
        properties: { name: nullableString, avatarUrl: nullableString },
      },
    },
    owner: {
      type: 'object',
      required: ['userId', 'fullName', 'displayName', 'avatarUrl'],
      properties: {
        userId: { type: 'string', format: 'uuid' },
        fullName: nullableString,
        displayName: nullableString,
        avatarUrl: nullableString,
      },
    },
  },
};
export const joinPreviewSuccessSchema = successSchema(joinPreviewDataSchema);

export const joinRequestDataSchema = {
  type: 'object',
  required: [
    'id',
    'familyId',
    'userId',
    'familyLabel',
    'status',
    'isMinor',
    'isSenior',
    'requestedAt',
    'expiresAt',
    'profile',
  ],
  properties: {
    kinLink: {
      ...kinLinkSpecDoc,
      nullable: true,
      description:
        'Người xin tự chọn: họ là gì của chủ nhóm (null = để quản lý chọn)',
    },
    id: { type: 'string', format: 'uuid' },
    familyId: { type: 'string', format: 'uuid' },
    userId: { type: 'string', format: 'uuid' },
    familyLabel: label,
    displayName: nullableString,
    status: { type: 'string', enum: ['requested'] },
    isMinor: { type: 'boolean' },
    isSenior: { type: 'boolean' },
    message: { ...nullableString, description: 'Lời nhắn của người xin' },
    source: {
      type: 'string',
      nullable: true,
      enum: ['code', 'qr', null],
      description: 'Nhập mã hay quét QR; null với yêu cầu cũ',
    },
    requestedAt: dateTime,
    expiresAt: dateTime,
    profile: {
      type: 'object',
      required: ['id', 'fullName', 'avatarUrl', 'gender'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        fullName: nullableString,
        avatarUrl: nullableString,
        gender: {
          type: 'string',
          enum: ['male', 'female', 'other'],
          nullable: true,
        },
      },
    },
  },
};

export const ownJoinRequestDataSchema = {
  type: 'object',
  required: [
    'id',
    'familyId',
    'userId',
    'familyLabel',
    'status',
    'requestedAt',
    'expiresAt',
    'family',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    familyId: { type: 'string', format: 'uuid' },
    userId: { type: 'string', format: 'uuid' },
    familyLabel: label,
    displayName: nullableString,
    status: { type: 'string', enum: ['requested'] },
    requestedAt: dateTime,
    expiresAt: dateTime,
    family: {
      ...familyDataSchema,
      properties: {
        ...familyDataSchema.properties,
        owner: {
          type: 'object',
          nullable: true,
          properties: {
            userId: { type: 'string', format: 'uuid' },
            fullName: nullableString,
            avatarUrl: nullableString,
          },
        },
      },
    },
  },
};

export const sentInvitationDataSchema = {
  ...familyMemberDataSchema,
  required: [...familyMemberDataSchema.required, 'expiresAt', 'isExpired'],
  properties: {
    ...familyMemberDataSchema.properties,
    expiresAt: dateTime,
    isExpired: { type: 'boolean' },
    phone: {
      ...nullableString,
      description: 'Bốn số cuối của SĐT đã nhập khi mời, nếu có',
    },
    email: {
      ...nullableString,
      description: 'Email đã nhập khi mời, đã che một phần, nếu có',
    },
    invitedBy: {
      type: 'object',
      nullable: true,
      properties: {
        id: { type: 'string', format: 'uuid' },
        fullName: nullableString,
        avatarUrl: nullableString,
      },
    },
  },
};
export const sentInvitationSuccessSchema = successSchema(
  sentInvitationDataSchema,
);

export const joinFamilyBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['code', 'familyLabel'],
  properties: {
    code: {
      type: 'string',
      minLength: 1,
      maxLength: 20,
      description: 'Không phân biệt hoa thường, bỏ khoảng trắng hai đầu',
    },
    familyLabel: label,
    displayName: { type: 'string', minLength: 1, maxLength: 100 },
    isHired: {
      type: 'boolean',
      description:
        'Người chăm sóc thuê. Bỏ trống thì theo nhãn (familyLabel = caregiver), như app cũ',
    },
    kinLink: kinLinkSpecDoc,
    message: { type: 'string', minLength: 1, maxLength: 300 },
    source: { type: 'string', enum: ['code', 'qr'] },
  },
};

export const archivedFamilyDataSchema = {
  ...familyDataSchema,
  properties: {
    ...familyDataSchema.properties,
    memberCount: { type: 'integer' },
    archivedAt: dateTime,
  },
};

export const familySummaryDataSchema = {
  type: 'object',
  required: ['familyId', 'openAlerts', 'lowBatteryMembers'],
  properties: {
    familyId: { type: 'string', format: 'uuid' },
    openAlerts: {
      type: 'integer',
      nullable: true,
      description:
        'Té ngã chưa xử lý + SOS đang mở; null khi người gọi không quản lý chăm sóc',
    },
    lowBatteryMembers: {
      type: 'integer',
      description: 'Số thành viên có pin dưới 20%',
    },
  },
};

export const primaryFamilySuccessSchema = successSchema({
  type: 'object',
  properties: {
    familyId: { type: 'string', format: 'uuid' },
    isPrimary: { type: 'boolean', enum: [true] },
  },
});

export const transferOwnershipBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['memberId'],
  properties: { memberId: { type: 'string', format: 'uuid' } },
};
