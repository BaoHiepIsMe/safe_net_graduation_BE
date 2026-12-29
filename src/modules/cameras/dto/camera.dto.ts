import { z } from 'zod';
import {
  CAMERA_DEFAULT_LIMIT,
  CAMERA_MAX_LIMIT,
  CAMERA_MAX_MONITORED_MEMBERS,
  CAMERA_VENDORS,
} from '../cameras.constants';

const uuid = z.string().uuid();
const trimmed = (max: number) => z.string().trim().min(1).max(max);
const connectionUrlSchema = z
  .url()
  .max(2048)
  .refine(
    (value) => {
      try {
        return ['rtsp:', 'rtsps:', 'https:'].includes(new URL(value).protocol);
      } catch {
        return false;
      }
    },
    {
      message: 'Connection URL protocol must be rtsp, rtsps, or https',
    },
  );

/** The family members the camera watches: 1 to 5, no repeats. */
const memberIdsSchema = z
  .array(uuid)
  .min(1)
  .max(CAMERA_MAX_MONITORED_MEMBERS)
  .refine((ids) => new Set(ids).size === ids.length, {
    message: 'memberIds must not repeat',
  });

export const familyCameraParamSchema = z.object({ familyId: uuid }).strict();
export const cameraParamSchema = z
  .object({ familyId: uuid, cameraId: uuid })
  .strict();

export const createCameraSchema = z
  .object({
    clientRequestId: z.string().uuid().toLowerCase().optional(),
    name: trimmed(100),
    locationLabel: trimmed(100).nullable().optional(),
    connectionUrl: connectionUrlSchema.optional(),
    /** `dahua`: the camera registers with the SafeNet gateway. */
    vendor: z.enum(CAMERA_VENDORS).default('generic'),
    memberIds: memberIdsSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.vendor !== 'dahua') return;
    if (value.connectionUrl !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['connectionUrl'],
        message: 'A gateway camera has no connection URL',
      });
    }
    if (value.memberIds === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['memberIds'],
        message: 'A gateway camera watches 1 to 5 members',
      });
    }
  });

// Up to five rectangles, normalized to ten-thousandths of the full video.
export const floorZonesSchema = z
  .array(z.number().int().min(0).max(10000))
  .max(20)
  .refine(
    (v) => {
      if (v.length % 4) return false;
      for (let i = 0; i < v.length; i += 4)
        if (v[i + 2] - v[i] < 200 || v[i + 3] - v[i + 1] < 200) return false;
      return true;
    },
    { message: 'Invalid floor rectangles' },
  );

export const lyingAlertSchema = z
  .object({
    cameraId: uuid,
    floorConfigId: uuid,
    clientRequestId: uuid,
    detectedAt: z.string().datetime({ offset: true }),
  })
  .strict();
export type LyingAlertDto = z.infer<typeof lyingAlertSchema>;

export const updateCameraSchema = z
  .object({
    name: trimmed(100).optional(),
    locationLabel: trimmed(100).nullable().optional(),
    connectionUrl: connectionUrlSchema.nullable().optional(),
    isActive: z.boolean().optional(),
    /** Replaces the members the camera watches. */
    memberIds: memberIdsSchema.optional(),
    fallDetectionEnabled: z.boolean().optional(),
    familyAlertsEnabled: z.boolean().optional(),
    floorZones: floorZonesSchema.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one field is required',
  });

export const cameraListQuerySchema = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(CAMERA_MAX_LIMIT)
      .default(CAMERA_DEFAULT_LIMIT),
    cursor: z
      .string()
      .regex(/^[A-Za-z0-9_-]+$/)
      .max(256)
      .optional(),
    active: z.enum(['true', 'false', 'all']).default('true'),
  })
  .strict();

/** Printable text with no control characters (no newline, tab, NUL…). */
const printable = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    // eslint-disable-next-line no-control-regex
    .regex(/^[^\u0000-\u001f\u007f]+$/);

/**
 * The camera's own login, typed once in the app on the home Wi-Fi. The
 * gateway signs in to the camera with it; the API stores it sealed and never
 * returns it.
 */
export const cameraLoginSchema = z
  .object({
    username: printable(64).refine((v) => v.trim() === v, {
      message: 'No leading or trailing spaces',
    }),
    password: printable(128),
  })
  .strict();

/** The gateway reports a camera's connection by its device id. */
export const cameraDeviceParamSchema = z
  .object({ deviceId: z.string().regex(/^[A-Za-z0-9-]{8,40}$/) })
  .strict();

export const cameraConnectionSchema = z
  .object({
    status: z.enum(['online', 'offline']),
    serialNumber: z.string().trim().min(1).max(64).optional(),
    model: z.string().trim().min(1).max(64).optional(),
  })
  .strict();

const total = z.number().int().min(0).max(1_000_000);

// Optional for workers deployed before per-camera monitoring.
const inventory = z.array(z.string().uuid()).max(10000).optional();
export const cameraHeartbeatSchema = z.discriminatedUnion('service', [
  z.strictObject({
    service: z.literal('ai'),
    activeCameraIds: inventory,
    /** Cameras whose picture is being analysed right now. */
    reading: total,
    /** Of those, too slow for the model to be reliable. */
    slow: total,
    crashes24h: total,
    pendingAlerts: total,
    oldestPendingSeconds: total,
    lostAlerts24h: total,
  }),
  z.strictObject({
    service: z.literal('gateway'),
    activeCameraIds: inventory,
    /** Streams with fall detection on that the gateway passes on now. */
    streams: total,
    diskFreePercent: z.number().int().min(0).max(100),
  }),
]);

/**
 * What the media server sends to check a request (MediaMTX HTTP auth).
 * Unknown fields are ignored: the media server may add more.
 */
export const mediaAuthSchema = z.object({
  user: z.string().max(256).optional().default(''),
  password: z.string().max(1024).optional().default(''),
  token: z.string().max(2048).optional().default(''),
  action: z.string().max(32),
  path: z.string().max(256).optional().default(''),
  query: z.string().max(4096).optional().default(''),
});

export type FamilyCameraParam = z.infer<typeof familyCameraParamSchema>;
export type CameraParam = z.infer<typeof cameraParamSchema>;
/** Input shape: `vendor` may be left out and means `generic`. */
export type CreateCameraDto = z.input<typeof createCameraSchema>;
export type UpdateCameraDto = z.infer<typeof updateCameraSchema>;
export type CameraListQueryDto = z.infer<typeof cameraListQuerySchema>;
export type CameraDeviceParam = z.infer<typeof cameraDeviceParamSchema>;
export type CameraLoginDto = z.infer<typeof cameraLoginSchema>;
export type CameraConnectionDto = z.infer<typeof cameraConnectionSchema>;
export type CameraHeartbeatDto = z.infer<typeof cameraHeartbeatSchema>;
export type MediaAuthDto = z.infer<typeof mediaAuthSchema>;

export interface CameraCursor {
  createdAt: Date;
  id: string;
}
