import type { SchemaObject } from '@nestjs/swagger';
import { successSchema } from '../../common/swagger/api-docs';

const floorZones = {
  type: 'array',
  items: { type: 'integer', minimum: 0, maximum: 10000 },
  maxItems: 20,
  description:
    'Up to 5 rectangles [left, top, right, bottom] flattened in full video coordinates. Each side spans at least 200 units. Empty disables prolonged lying alerts.',
};
export const cameraDataSchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'id',
    'familyId',
    'name',
    'locationLabel',
    'isActive',
    'vendor',
    'connectivityStatus',
    'monitoringStatus',
    'lastOnlineAt',
    'model',
    'fallDetectionEnabled',
    'familyAlertsEnabled',
    'monitoredMemberIds',
    'hasConnectionConfiguration',
    'hasLogin',
    'pairing',
    'createdAt',
    'updatedAt',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    familyId: { type: 'string', format: 'uuid' },
    name: { type: 'string', maxLength: 100 },
    locationLabel: { type: 'string', maxLength: 100, nullable: true },
    vendor: {
      type: 'string',
      enum: ['generic', 'dahua'],
      description: '`dahua`: the camera connects out to the SafeNet gateway.',
    },
    isActive: { type: 'boolean' },
    monitoringStatus: {
      type: 'string',
      nullable: true,
      enum: [
        'checking',
        'disabled',
        'protecting',
        'ai_down',
        'camera_offline',
        'gateway_down',
      ],
    },
    connectivityStatus: {
      type: 'string',
      enum: ['unknown', 'pending', 'pairing_expired', 'online', 'offline'],
      description:
        '`unknown` for generic cameras; gateway cameras report the rest.',
    },
    lastOnlineAt: { type: 'string', format: 'date-time', nullable: true },
    model: { type: 'string', maxLength: 64, nullable: true },
    fallDetectionEnabled: { type: 'boolean' },
    familyAlertsEnabled: { type: 'boolean' },
    floorZones,
    monitoredMemberIds: {
      type: 'array',
      maxItems: 5,
      items: { type: 'string', format: 'uuid' },
    },
    hasConnectionConfiguration: { type: 'boolean' },
    hasLogin: {
      type: 'boolean',
      description:
        'The gateway has a login for this gateway camera (never the login itself)',
    },
    pairing: {
      type: 'object',
      nullable: true,
      description:
        'Only for camera admins while a gateway camera waits for its first registration.',
      required: ['deviceId', 'gatewayHost', 'gatewayPort', 'expiresAt'],
      properties: {
        deviceId: { type: 'string', example: 'sn-0123456789abcdef' },
        gatewayHost: { type: 'string', example: 'cam.example.com' },
        gatewayPort: { type: 'integer', example: 7000 },
        expiresAt: { type: 'string', format: 'date-time' },
      },
    },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
  },
};

export const createCameraBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['name'],
  properties: {
    clientRequestId: {
      type: 'string',
      format: 'uuid',
      description:
        'Stable ID for this create intent. Replay returns the same resource; changed payload with the same ID returns 409.',
    },
    name: { type: 'string', minLength: 1, maxLength: 100 },
    locationLabel: {
      type: 'string',
      minLength: 1,
      maxLength: 100,
      nullable: true,
    },
    connectionUrl: {
      type: 'string',
      format: 'uri',
      maxLength: 2048,
      description:
        'Write-only connection configuration. Allowed schemes: rtsp, rtsps, https.',
      example: 'rtsps://camera.example.invalid/live',
    },
    vendor: { type: 'string', enum: ['generic', 'dahua'], default: 'generic' },
    memberIds: {
      type: 'array',
      minItems: 1,
      maxItems: 5,
      uniqueItems: true,
      items: { type: 'string', format: 'uuid' },
      description:
        'Accepted members of this family the camera watches. Required for `dahua`.',
    },
  },
};

// The vendor is fixed once the camera exists.
const {
  vendor: _vendor,
  clientRequestId: _requestId,
  ...updatableProperties
} = createCameraBodySchema.properties;

export const updateCameraBodySchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    ...updatableProperties,
    floorZones,
    familyAlertsEnabled: {
      type: 'boolean',
      description:
        'Send camera fall alerts to authorized recipients. Detection and history are independent.',
    },
    connectionUrl: {
      ...createCameraBodySchema.properties.connectionUrl,
      nullable: true,
    },
    isActive: { type: 'boolean' },
    fallDetectionEnabled: {
      type: 'boolean',
      description: 'Gateway cameras with at least one watched member only.',
    },
  },
};

export const cameraViewTokenSuccessSchema = successSchema({
  type: 'object',
  required: ['token', 'expiresAt', 'streamUrl'],
  properties: {
    token: {
      type: 'string',
      description: 'Send as `Authorization: Bearer` to the media server.',
    },
    expiresAt: { type: 'string', format: 'date-time' },
    streamUrl: { type: 'string', format: 'uri' },
  },
});

export const cameraConnectionBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['status'],
  properties: {
    status: { type: 'string', enum: ['online', 'offline'] },
    serialNumber: { type: 'string', maxLength: 64 },
    model: { type: 'string', maxLength: 64 },
  },
};

const total = { type: 'integer', minimum: 0, maximum: 1_000_000 };

export const cameraHeartbeatBodySchema: SchemaObject = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: [
        'service',
        'reading',
        'slow',
        'crashes24h',
        'pendingAlerts',
        'oldestPendingSeconds',
        'lostAlerts24h',
      ],
      properties: {
        service: { type: 'string', enum: ['ai'] },
        activeCameraIds: {
          type: 'array',
          maxItems: 10000,
          items: { type: 'string', format: 'uuid' },
        },
        reading: total,
        slow: total,
        crashes24h: total,
        pendingAlerts: total,
        oldestPendingSeconds: total,
        lostAlerts24h: total,
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['service', 'streams', 'diskFreePercent'],
      properties: {
        service: { type: 'string', enum: ['gateway'] },
        activeCameraIds: {
          type: 'array',
          maxItems: 10000,
          items: { type: 'string', format: 'uuid' },
        },
        streams: total,
        diskFreePercent: { type: 'integer', minimum: 0, maximum: 100 },
      },
    },
  ],
};

export const cameraRegistrationSchema = {
  type: 'object',
  required: ['cameraId', 'streamPath', 'fallDetectionEnabled', 'login'],
  properties: {
    cameraId: { type: 'string', format: 'uuid' },
    deviceId: { type: 'string' },
    streamPath: { type: 'string' },
    fallDetectionEnabled: { type: 'boolean' },
    floorZones,
    floorConfigId: { type: 'string', format: 'uuid' },
    login: {
      type: 'object',
      nullable: true,
      description: 'Camera login for the gateway; internal route only',
      required: ['username', 'password'],
      properties: {
        username: { type: 'string' },
        password: { type: 'string' },
      },
    },
  },
};

export const cameraLoginBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['username', 'password'],
  properties: {
    username: { type: 'string', minLength: 1, maxLength: 64, example: 'admin' },
    password: {
      type: 'string',
      minLength: 1,
      maxLength: 128,
      format: 'password',
    },
  },
};

export const cameraRegistrationListSuccessSchema = successSchema({
  type: 'array',
  items: cameraRegistrationSchema,
});

export const cameraSuccessSchema = successSchema(cameraDataSchema);
export const cameraListSuccessSchema = {
  type: 'object',
  required: ['success', 'data', 'pagination'],
  properties: {
    success: { type: 'boolean' },
    data: { type: 'array', items: cameraDataSchema },
    pagination: {
      type: 'object',
      required: ['limit', 'nextCursor', 'hasMore'],
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        nextCursor: { type: 'string', nullable: true },
        hasMore: { type: 'boolean' },
      },
    },
  },
};
