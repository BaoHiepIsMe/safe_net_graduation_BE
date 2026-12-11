import { successSchema } from '../../common/swagger/api-docs';

const nullableString = { type: 'string', nullable: true };
const dateTime = { type: 'string', format: 'date-time' };

export const reportFallBodySchema: any = {
  type: 'object',
  additionalProperties: false,
  required: ['clientRequestId', 'detectedAt', 'outcome'],
  properties: {
    clientRequestId: {
      type: 'string',
      format: 'uuid',
      description: 'Re-sending the same id returns the stored rows.',
    },
    deviceId: { type: 'string', format: 'uuid' },
    detectedAt: dateTime,
    confidence: { type: 'number', minimum: 0, maximum: 1 },
    outcome: {
      type: 'string',
      enum: ['confirmed_ok', 'sos_sent', 'sos_failed'],
      description:
        'confirmed_ok = the person pressed "Tôi ổn"; sos_sent = the countdown ran out and the server has the SOS (or one was already open); sos_failed = the countdown ran out but the SOS never reached the server (stored as status detected).',
    },
    sosClientRequestId: {
      type: 'string',
      format: 'uuid',
      description: 'The clientRequestId of the SOS sent for this fall.',
    },
    falseAlarm: {
      type: 'boolean',
      enum: [true],
      description:
        'Only with confirmed_ok: the person said it was a false alarm. Re-send the stored report (same clientRequestId) with it to record the answer; it is kept once and never cleared.',
    },
    latitude: { type: 'number', minimum: -90, maximum: 90 },
    longitude: { type: 'number', minimum: -180, maximum: 180 },
  },
};

export const reviewFallBodySchema: any = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  description: 'Send `status`, `memberId`, or both.',
  properties: {
    status: { type: 'string', enum: ['resolved', 'false_alarm'] },
    note: {
      type: 'string',
      maxLength: 500,
      nullable: true,
      description: 'Only together with `status`.',
    },
    memberId: {
      type: 'string',
      format: 'uuid',
      description:
        'Who fell, for a camera fall with `member: null`. One of the members the camera watches; set once.',
    },
  },
};

export const cameraFallBodySchema: any = {
  type: 'object',
  additionalProperties: false,
  required: ['clientRequestId', 'detectedAt', 'confidence'],
  properties: {
    clientRequestId: { type: 'string', format: 'uuid' },
    detectedAt: { type: 'string', format: 'date-time' },
    confidence: { type: 'number', minimum: 0, maximum: 1 },
    trackId: { type: 'integer', minimum: 0 },
    model: { type: 'string', maxLength: 64 },
  },
};

export const fallEventDataSchema: any = {
  type: 'object',
  required: [
    'id',
    'familyId',
    'member',
    'sourceType',
    'deviceId',
    'camera',
    'confidence',
    'status',
    'location',
    'detectedAt',
    'resolvedAt',
    'resolvedBy',
    'note',
    'falseAlarm',
    'sosEventId',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    familyId: { type: 'string', format: 'uuid' },
    member: {
      type: 'object',
      nullable: true,
      description:
        'Null only for a camera fall when the camera watches several people and nobody has said who fell yet.',
      required: ['memberId', 'userId', 'displayName', 'avatarUrl'],
      properties: {
        memberId: { type: 'string', format: 'uuid' },
        userId: { type: 'string', format: 'uuid' },
        displayName: nullableString,
        avatarUrl: nullableString,
      },
    },
    sourceType: { type: 'string', enum: ['phone', 'camera'] },
    deviceId: { type: 'string', format: 'uuid', nullable: true },
    camera: {
      type: 'object',
      nullable: true,
      required: ['id', 'name'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string' },
      },
    },
    confidence: { type: 'number', nullable: true },
    status: {
      type: 'string',
      enum: ['detected', 'confirmed_ok', 'sos_sent', 'resolved', 'false_alarm'],
    },
    location: {
      type: 'object',
      nullable: true,
      required: ['latitude', 'longitude'],
      properties: {
        latitude: { type: 'number' },
        longitude: { type: 'number' },
      },
    },
    detectedAt: dateTime,
    resolvedAt: { ...dateTime, nullable: true },
    resolvedBy: {
      type: 'object',
      nullable: true,
      required: ['id', 'fullName'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        fullName: nullableString,
      },
    },
    note: nullableString,
    falseAlarm: {
      type: 'boolean',
      description: 'The person said this "Tôi ổn" fall was a false alarm.',
    },
    sosEventId: { type: 'string', format: 'uuid', nullable: true },
  },
};

export const fallEventSuccessSchema: any = successSchema(fallEventDataSchema);

export const fallReportSuccessSchema: any = {
  type: 'object',
  required: ['success', 'data'],
  properties: {
    success: { type: 'boolean' },
    data: { type: 'array', items: fallEventDataSchema },
  },
};

export const fallEventListSuccessSchema: any = {
  type: 'object',
  required: ['success', 'data', 'pagination'],
  properties: {
    success: { type: 'boolean' },
    data: { type: 'array', items: fallEventDataSchema },
    pagination: {
      type: 'object',
      required: ['limit', 'nextCursor', 'hasMore'],
      properties: {
        limit: { type: 'integer' },
        nextCursor: nullableString,
        hasMore: { type: 'boolean' },
      },
    },
  },
};
