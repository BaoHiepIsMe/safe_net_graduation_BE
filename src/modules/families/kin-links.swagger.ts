import { successSchema } from '../../common/swagger/api-docs';
import { KIN_LINK_KINDS } from './dto/kin-link.dto';
import { DECLARABLE_CODES, KINSHIP_CODES } from './kinship/kinship.codes';

const uuid = { type: 'string', format: 'uuid' };
const nullableUuid = { type: 'string', format: 'uuid', nullable: true };

export const kinLinkBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['fromMemberId', 'toMemberId', 'kind'],
  description:
    'Từ fromMember tới toMember: parent = from là cha/mẹ của to; declared = from là [declaredCode] của to. spouse và sibling được lưu theo id nhỏ trước.',
  properties: {
    fromMemberId: uuid,
    toMemberId: uuid,
    kind: { type: 'string', enum: [...KIN_LINK_KINDS] },
    variant: {
      type: 'string',
      enum: ['birth', 'step', 'adoptive'],
      description: 'Chỉ với parent; mặc định birth',
    },
    spouseStatus: {
      type: 'string',
      enum: ['current', 'former'],
      description: 'Chỉ với spouse; mặc định current',
    },
    olderMemberId: {
      ...nullableUuid,
      description: 'Chỉ với sibling: người lớn hơn, bỏ trống nếu chưa rõ',
    },
    halfSibling: { type: 'boolean', description: 'Chỉ với sibling' },
    declaredCode: { type: 'string', enum: [...DECLARABLE_CODES] },
    note: {
      type: 'string',
      nullable: true,
      maxLength: 500,
      description: 'Lời nhắn đi kèm đề xuất quan hệ.',
    },
  },
};

export const kinLinkSpecDoc = {
  type: 'object',
  additionalProperties: false,
  required: ['relation'],
  description:
    'Người mới là [relation] của [memberId] (bỏ trống memberId = chủ nhóm; khi xin vào bằng mã chỉ được là chủ nhóm). Chờ xác nhận tới khi người được mời đồng ý hoặc quản lý duyệt.',
  properties: {
    memberId: uuid,
    relation: {
      type: 'string',
      enum: ['parent', 'child', 'spouse', 'sibling', 'declared', 'grandchild'],
    },
    note: { type: 'string', nullable: true, maxLength: 500 },
    side: {
      type: 'string',
      enum: ['paternal', 'maternal'],
      description: 'Chỉ với grandchild: cháu nội / cháu ngoại',
    },
    variant: {
      type: 'string',
      enum: ['birth', 'step', 'adoptive'],
      description: 'Chỉ với parent / child; mặc định birth',
    },
    older: {
      type: 'string',
      enum: ['new', 'member'],
      nullable: true,
      description: 'Chỉ với sibling: ai lớn hơn',
    },
    declaredCode: { type: 'string', enum: [...DECLARABLE_CODES] },
  },
};

export const kinLinkPreviewNewBodyDoc = {
  type: 'object',
  additionalProperties: false,
  required: ['kinLink'],
  properties: {
    kinLink: kinLinkSpecDoc,
    candidateMemberId: {
      ...uuid,
      description: 'Yêu cầu vào nhóm đang duyệt (lấy giới tính, tuổi)',
    },
  },
};

export const kinLinkDataSchema = {
  type: 'object',
  properties: {
    id: uuid,
    familyId: uuid,
    fromMemberId: uuid,
    toMemberId: uuid,
    kind: { type: 'string', enum: [...KIN_LINK_KINDS, 'removal'] },
    variant: { type: 'string', nullable: true },
    spouseStatus: { type: 'string', nullable: true },
    olderMemberId: nullableUuid,
    halfSibling: { type: 'boolean' },
    declaredCode: { type: 'string', nullable: true },
    status: { type: 'string', enum: ['pending', 'confirmed'] },
    replacesLinkId: nullableUuid,
    createdByUserId: nullableUuid,
    note: { type: 'string', nullable: true, maxLength: 500 },
    createdAt: { type: 'string', format: 'date-time' },
    confirmedAt: { type: 'string', format: 'date-time', nullable: true },
  },
};

const kinshipValue = {
  type: 'string',
  enum: [...KINSHIP_CODES, 'conflict', 'unknown'],
};

export const kinLinkPreviewNewSuccessSchema = successSchema({
  type: 'object',
  properties: {
    valid: { type: 'boolean' },
    violation: { type: 'string', nullable: true },
    newIsTo: {
      type: 'object',
      additionalProperties: kinshipValue,
      description: 'memberId -> người mới là gì của thành viên đó',
    },
  },
});

export const kinLinkSuccessSchema = successSchema(kinLinkDataSchema);
export const kinLinkListSuccessSchema = successSchema({
  type: 'array',
  items: kinLinkDataSchema,
});
export const kinLinkOptionalSuccessSchema = successSchema({
  ...kinLinkDataSchema,
  nullable: true,
  description: 'null khi đã xoá ngay; một đề xuất xoá khi cần người kia duyệt',
});
export const kinLinkPreviewSuccessSchema = successSchema({
  type: 'object',
  properties: {
    valid: { type: 'boolean' },
    violation: {
      type: 'string',
      nullable: true,
      enum: ['too_many_parents', 'ancestor_cycle', 'sibling_order_cycle', null],
    },
    fromIsToTo: kinshipValue,
    toIsToFrom: kinshipValue,
    kinship: {
      type: 'object',
      additionalProperties: kinshipValue,
      description: 'memberId -> danh xưng theo người gọi',
    },
  },
});

export const kinLinkFromSpecBodyDoc = {
  type: 'object',
  additionalProperties: false,
  required: ['memberId', 'kinLink'],
  properties: {
    memberId: { ...uuid, description: 'Người được nói tới (M là ... của ...)' },
    kinLink: kinLinkSpecDoc,
    replacesLinkId: {
      ...uuid,
      description: 'Sửa liên kết đang có hiệu lực giữa cùng hai người',
    },
  },
};

export const kinAttentionSuccessSchema = successSchema({
  type: 'object',
  properties: {
    toDecide: {
      type: 'array',
      items: kinLinkDataSchema,
      description: 'Đề xuất đang chờ người gọi đồng ý / từ chối',
    },
    conflicts: {
      type: 'array',
      items: uuid,
      description: 'Thành viên mà danh xưng với người gọi đang mâu thuẫn',
    },
    suggestions: {
      type: 'array',
      description:
        'Chỉ quản lý: gợi ý từ nhãn cũ. Có kinLink = gợi ý cụ thể; nudge = chỉ nhắc nối quan hệ',
      items: {
        type: 'object',
        properties: {
          memberId: uuid,
          label: { type: 'string' },
          kinLink: kinLinkSpecDoc,
          nudge: { type: 'boolean' },
        },
      },
    },
    count: { type: 'integer' },
  },
});
