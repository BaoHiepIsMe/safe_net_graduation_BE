import { successSchema } from '../../common/swagger/api-docs';

const nullableDate = { type: 'string', format: 'date-time', nullable: true };
const nullableUuid = { type: 'string', format: 'uuid', nullable: true };

export const sosContactDataSchema = {
  type: 'object',
  required: [
    'id',
    'contactName',
    'phone',
    'priority',
    'isActive',
    'relationship',
    'linkedUser',
    'createdAt',
    'updatedAt',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    contactName: { type: 'string', maxLength: 100 },
    phone: { type: 'string', maxLength: 16 },
    priority: { type: 'integer', minimum: 1, maximum: 100 },
    isActive: { type: 'boolean' },
    relationship: {
      type: 'string',
      enum: ['family', 'doctor', 'neighbor', 'other'],
      nullable: true,
    },
    linkedUser: {
      type: 'object',
      nullable: true,
      required: ['id', 'fullName', 'avatarUrl'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        fullName: { type: 'string', nullable: true },
        avatarUrl: { type: 'string', nullable: true },
      },
    },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
  },
};

export const sosEventDataSchema = {
  type: 'object',
  required: [
    'id',
    'clientRequestId',
    'status',
    'actor',
    'message',
    'location',
    'pressedAt',
    'triggeredAt',
    'resolvedAt',
    'cancelledAt',
    'handledBy',
    'handledAt',
    'resolvedBy',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    clientRequestId: nullableUuid,
    sourceDevice: {
      type: 'object',
      nullable: true,
      description: 'Chỉ định danh và tên hiển thị của thiết bị phát SOS.',
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string', nullable: true },
      },
    },
    status: { type: 'string', enum: ['active', 'resolved', 'cancelled'] },
    actor: {
      type: 'object',
      required: ['id', 'fullName', 'avatarUrl'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        fullName: { type: 'string', nullable: true },
        avatarUrl: { type: 'string', nullable: true },
      },
    },
    message: { type: 'string', nullable: true, maxLength: 500 },
    location: {
      type: 'object',
      description:
        'Vị trí mới nhất người bấm gửi bổ sung (POST /sos/{id}/location), ' +
        'không có thì là vị trí lúc bấm.',
      required: [
        'available',
        'latitude',
        'longitude',
        'accuracy',
        'recordedAt',
      ],
      properties: {
        available: { type: 'boolean' },
        latitude: {
          type: 'number',
          minimum: -90,
          maximum: 90,
          nullable: true,
        },
        longitude: {
          type: 'number',
          minimum: -180,
          maximum: 180,
          nullable: true,
        },
        accuracy: { type: 'number', minimum: 0, nullable: true },
        recordedAt: nullableDate,
      },
    },
    pressedAt: {
      ...nullableDate,
      description:
        'Lúc bấm SOS theo đồng hồ điện thoại. Có thể sớm hơn triggeredAt nhiều ' +
        'khi máy mất mạng rồi gửi lại.',
    },
    triggeredAt: {
      type: 'string',
      format: 'date-time',
      description: 'Lúc server nhận SOS.',
    },
    resolvedAt: nullableDate,
    cancelledAt: nullableDate,
    handledBy: {
      type: 'object',
      nullable: true,
      description: 'Người nhận đã bấm "Đã nhận, đang xử lý".',
      required: ['id', 'fullName', 'avatarUrl'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        fullName: { type: 'string', nullable: true },
        avatarUrl: { type: 'string', nullable: true },
      },
    },
    handledAt: nullableDate,
    resolvedBy: {
      type: 'object',
      nullable: true,
      description:
        'Người quản lý đã kết thúc SOS thay; null khi người gửi tự kết thúc.',
      required: ['id', 'fullName', 'avatarUrl'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        fullName: { type: 'string', nullable: true },
        avatarUrl: { type: 'string', nullable: true },
      },
    },
    canResolve: {
      type: 'boolean',
      description:
        'Chỉ có ở API chi tiết: người gọi có được kết thúc SOS này không.',
    },
  },
};

const emergencyLocationBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['latitude', 'longitude', 'recordedAt'],
  properties: {
    latitude: { type: 'number', minimum: -90, maximum: 90 },
    longitude: { type: 'number', minimum: -180, maximum: 180 },
    accuracy: { type: 'number', minimum: 0, nullable: true },
    recordedAt: { type: 'string', format: 'date-time' },
  },
};

export const updateSosLocationBodySchema = {
  ...emergencyLocationBodySchema,
  description:
    'Vị trí tốt hơn cho SOS đang active, chỉ người bấm gửi. recordedAt phải mới ' +
    'hơn vị trí đang có; cũ hơn thì trả SOS không đổi.',
};

export const createSosContactBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['contactName', 'phone'],
  properties: {
    contactName: { type: 'string', minLength: 1, maxLength: 100 },
    phone: { type: 'string', minLength: 8, maxLength: 30 },
    contactUserId: nullableUuid,
    priority: { type: 'integer', minimum: 1, maximum: 100, default: 1 },
    relationship: {
      type: 'string',
      enum: ['family', 'doctor', 'neighbor', 'other'],
      nullable: true,
    },
  },
};

export const updateSosContactBodySchema = {
  ...createSosContactBodySchema,
  required: [],
  minProperties: 1,
  properties: {
    ...createSosContactBodySchema.properties,
    isActive: { type: 'boolean' },
  },
};

export const triggerSosBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['clientRequestId'],
  properties: {
    clientRequestId: { type: 'string', format: 'uuid' },
    deviceId: { type: 'string', format: 'uuid' },
    message: { type: 'string', minLength: 1, maxLength: 500 },
    pressedAt: {
      type: 'string',
      format: 'date-time',
      description:
        'Lúc bấm SOS theo đồng hồ điện thoại (máy mất mạng gửi lại sau). ' +
        'Không ở tương lai quá 5 phút, không cũ hơn 2 giờ. Không tính vào idempotency.',
    },
    location: {
      ...emergencyLocationBodySchema,
      description:
        'Vị trí GPS lấy một lần lúc bấm SOS, gửi kể cả khi đã tắt chia sẻ vị trí. ' +
        'Chỉ lưu trên sự kiện SOS, không vào lịch sử hay Family Map. ' +
        'Không gửi thì dùng vị trí hiện tại đã theo dõi. Không tính vào idempotency.',
    },
  },
};

export const emptySosBodySchema = {
  type: 'object',
  additionalProperties: false,
  maxProperties: 0,
};

export const sosContactSuccessSchema = successSchema(sosContactDataSchema);
export const sosEventSuccessSchema = successSchema(sosEventDataSchema);
export const sosContactListSuccessSchema = {
  type: 'object',
  required: ['success', 'data', 'pagination'],
  properties: {
    success: { type: 'boolean' },
    data: { type: 'array', items: sosContactDataSchema },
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
export const sosHistorySuccessSchema = {
  type: 'object',
  required: ['success', 'data', 'pagination'],
  properties: {
    success: { type: 'boolean' },
    data: {
      type: 'array',
      items: {
        allOf: [
          sosEventDataSchema,
          {
            type: 'object',
            required: ['recipientCount'],
            properties: {
              recipientCount: {
                type: 'integer',
                minimum: 0,
                description:
                  'Số người được báo: thành viên nhận trong app và liên hệ ' +
                  'ngoài app được nhắn SMS. Mỗi người tính một lần.',
              },
            },
          },
        ],
      },
    },
    pagination: {
      type: 'object',
      required: ['limit', 'nextCursor', 'hasMore'],
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        nextCursor: { type: 'string', nullable: true },
        hasMore: { type: 'boolean' },
      },
    },
    summary: {
      type: 'object',
      description:
        'Chỉ có ở trang đầu (không có cursor). Đếm theo scope, bỏ qua status.',
      required: ['total', 'active', 'resolved', 'cancelled'],
      properties: {
        total: { type: 'integer', minimum: 0 },
        active: { type: 'integer', minimum: 0 },
        resolved: { type: 'integer', minimum: 0 },
        cancelled: { type: 'integer', minimum: 0 },
      },
    },
  },
};

const sosAlertTargetSchema = {
  type: 'object',
  required: [
    'kind',
    'name',
    'phone',
    'userId',
    'sosContactId',
    'priority',
    'age',
    'canManage',
    'call',
    'sms',
  ],
  properties: {
    kind: { type: 'string', enum: ['sos_contact', 'family_member'] },
    name: { type: 'string' },
    phone: { type: 'string', example: '+84912345678' },
    userId: nullableUuid,
    sosContactId: nullableUuid,
    priority: { type: 'integer', nullable: true },
    age: {
      type: 'integer',
      nullable: true,
      description: 'Tuổi đã tính sẵn; không trả ngày sinh.',
    },
    canManage: { type: 'boolean' },
    call: {
      type: 'boolean',
      description: 'Chỉ người liên hệ SOS được gọi (2 vòng theo priority).',
    },
    sms: { type: 'boolean' },
  },
};

export const sosAlertTargetsSuccessSchema = successSchema({
  type: 'array',
  description:
    'Người liên hệ SOS đang bật theo priority, rồi tối đa 5 thành viên 18–60 tuổi ' +
    'có số điện thoại (người quản lý trước). Đã bỏ số trùng và chính mình.',
  items: sosAlertTargetSchema,
});

const sosDispatchSchema = {
  type: 'object',
  required: [
    'id',
    'channel',
    'kind',
    'round',
    'phone',
    'target',
    'simSlot',
    'status',
    'errorCategory',
    'attemptedAt',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    channel: { type: 'string', enum: ['sms', 'call'] },
    kind: { type: 'string', enum: ['alert', 'location', 'safe'] },
    round: { type: 'integer', minimum: 1, maximum: 3 },
    phone: {
      type: 'string',
      description: 'Người không phải người bấm SOS chỉ thấy 3 số cuối.',
    },
    target: {
      type: 'object',
      required: ['userId', 'name', 'sosContactId'],
      properties: {
        userId: nullableUuid,
        name: { type: 'string', nullable: true },
        sosContactId: nullableUuid,
      },
    },
    simSlot: { type: 'integer', minimum: 0, maximum: 3, nullable: true },
    status: {
      type: 'string',
      enum: ['sent', 'failed', 'called', 'call_short'],
    },
    errorCategory: { type: 'string', nullable: true },
    attemptedAt: { type: 'string', format: 'date-time' },
  },
};

export const reportSosDispatchesBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['dispatches'],
  properties: {
    dispatches: {
      type: 'array',
      minItems: 1,
      maxItems: 50,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['channel', 'phone', 'status', 'attemptedAt'],
        properties: {
          channel: { type: 'string', enum: ['sms', 'call'] },
          kind: {
            type: 'string',
            enum: ['alert', 'location', 'safe'],
            default: 'alert',
          },
          round: { type: 'integer', minimum: 1, maximum: 3, default: 1 },
          phone: { type: 'string', minLength: 8, maxLength: 30 },
          simSlot: { type: 'integer', minimum: 0, maximum: 3, nullable: true },
          status: {
            type: 'string',
            enum: ['sent', 'failed', 'called', 'call_short'],
            description: 'sms: sent|failed. call: called|call_short|failed.',
          },
          errorCategory: {
            type: 'string',
            pattern: '^[a-z0-9_]{1,40}$',
            nullable: true,
          },
          attemptedAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
  description:
    'Idempotent theo (channel, kind, phone, round). Số không nằm trong ' +
    'alert-targets hiện tại bị bỏ qua và đếm vào ignored.',
};

export const sosDispatchListSuccessSchema = {
  type: 'object',
  required: ['success', 'data', 'pushDeliveries'],
  properties: {
    success: { type: 'boolean' },
    data: { type: 'array', items: sosDispatchSchema },
    pushDeliveries: {
      type: 'array',
      description:
        'Kết quả audit FCM của người nhận còn quyền truy cập. sent nghĩa là FCM chấp nhận, không phải đã đọc.',
      items: {
        type: 'object',
        properties: {
          targetUserId: { type: 'string', format: 'uuid' },
          targetName: { type: 'string', nullable: true },
          status: {
            type: 'string',
            enum: ['sent', 'pending', 'failed', 'unavailable'],
          },
          attemptedAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
};

export const sosDispatchReportSuccessSchema = {
  type: 'object',
  required: ['success', 'data', 'ignored'],
  properties: {
    success: { type: 'boolean' },
    data: { type: 'array', items: sosDispatchSchema },
    ignored: {
      type: 'integer',
      minimum: 0,
      description:
        'Số lần thử bị bỏ vì số điện thoại không còn trong alert-targets.',
    },
  },
};
