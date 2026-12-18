import { z } from 'zod';
import {
  FALL_DETECTED_FUTURE_TOLERANCE_MS,
  FALL_DETECTED_MAX_AGE_MS,
  FALL_EVENT_DEFAULT_LIMIT,
  FALL_EVENT_MAX_LIMIT,
  FALL_REPORT_OUTCOMES,
  FALL_REVIEW_STATUSES,
  FALL_SNAPSHOT_MAX_BYTES,
} from '../fall-events.constants';

const uuid = z.string().uuid();

export const reportFallSchema = z
  .object({
    clientRequestId: uuid,
    deviceId: uuid.optional(),
    detectedAt: z.iso.datetime({ offset: true }),
    confidence: z.number().min(0).max(1).optional(),
    outcome: z.enum(FALL_REPORT_OUTCOMES),
    /** The SOS the phone sent for this fall, when [outcome] is `sos_sent`. */
    sosClientRequestId: uuid.optional(),
    /**
     * The person said this "Tôi ổn" fall was a false alarm. Only with
     * `confirmed_ok`; re-sending a stored report with it records the answer.
     */
    falseAlarm: z.literal(true).optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if ((value.latitude === undefined) !== (value.longitude === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['longitude'],
        message: 'latitude and longitude go together',
      });
    }
    const detectedAt = Date.parse(value.detectedAt);
    const now = Date.now();
    if (
      detectedAt > now + FALL_DETECTED_FUTURE_TOLERANCE_MS ||
      detectedAt < now - FALL_DETECTED_MAX_AGE_MS
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['detectedAt'],
        message: 'detectedAt must be within the last 7 days, not the future',
      });
    }
    if (value.falseAlarm && value.outcome !== 'confirmed_ok') {
      ctx.addIssue({
        code: 'custom',
        path: ['falseAlarm'],
        message: 'Only a fall the person confirmed OK can be a false alarm',
      });
    }
    if (value.outcome !== 'sos_sent' && value.sosClientRequestId) {
      ctx.addIssue({
        code: 'custom',
        path: ['sosClientRequestId'],
        message: 'Only a fall that sent an SOS links one',
      });
    }
  });

export const fallFamilyParamSchema = z.object({ familyId: uuid }).strict();
export const fallEventParamSchema = z
  .object({ familyId: uuid, fallEventId: uuid })
  .strict();

/** `since` (inclusive) and `until` (exclusive) on `detectedAt`. */
const fallRangeShape = {
  since: z.iso.datetime({ offset: true }).optional(),
  until: z.iso.datetime({ offset: true }).optional(),
};

const checkRange = (
  value: { since?: string; until?: string },
  ctx: z.RefinementCtx,
) => {
  if (
    value.since !== undefined &&
    value.until !== undefined &&
    Date.parse(value.since) >= Date.parse(value.until)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['until'],
      message: 'until must be after since',
    });
  }
};

export const fallListQuerySchema = z
  .object({
    memberId: uuid.optional(),
    ...fallRangeShape,
    /** `true`: only falls still needing a check (detected, sos_sent). */
    open: z.enum(['true', 'false']).optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(FALL_EVENT_MAX_LIMIT)
      .default(FALL_EVENT_DEFAULT_LIMIT),
    cursor: z
      .string()
      .regex(/^[A-Za-z0-9_-]+$/)
      .max(256)
      .optional(),
  })
  .strict()
  .superRefine(checkRange);

/** Counts per status of the falls the caller sees, over a period. */
export const fallSummaryQuerySchema = z
  .object({
    memberId: uuid.optional(),
    ...fallRangeShape,
  })
  .strict()
  .superRefine(checkRange);

export const reviewFallSchema = z
  .object({
    status: z.enum(FALL_REVIEW_STATUSES),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

/** The camera AI reports a fall it saw (internal, service token). */
export const cameraFallParamSchema = z.object({ cameraId: uuid }).strict();

export const cameraFallSchema = z
  .object({
    /** Same id on a retry returns the stored fall. */
    clientRequestId: uuid,
    detectedAt: z.iso.datetime({ offset: true }),
    confidence: z.number().min(0).max(1),
    /** The AI's id for the person in view; not a family member. */
    trackId: z.number().int().min(0).max(1_000_000).optional(),
    model: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,64}$/)
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const detectedAt = Date.parse(value.detectedAt);
    const now = Date.now();
    if (
      detectedAt > now + FALL_DETECTED_FUTURE_TOLERANCE_MS ||
      detectedAt < now - FALL_DETECTED_MAX_AGE_MS
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['detectedAt'],
        message: 'detectedAt must be within the last 7 days, not the future',
      });
    }
  });

/** The camera AI attaches the frame it saw to a fall it reported. */
export const cameraFallSnapshotParamSchema = z
  .object({ cameraId: uuid, fallEventId: uuid })
  .strict();

export const cameraFallSnapshotSchema = z
  .object({
    /** One JPEG, base64; the decoded size is checked by the service. */
    imageBase64: z
      .base64()
      .min(4)
      .max(Math.ceil(FALL_SNAPSHOT_MAX_BYTES / 3) * 4),
  })
  .strict();

export type ReportFallDto = z.infer<typeof reportFallSchema>;
export type FallFamilyParam = z.infer<typeof fallFamilyParamSchema>;
export type FallEventParam = z.infer<typeof fallEventParamSchema>;
export type FallListQueryDto = z.infer<typeof fallListQuerySchema>;
export type FallSummaryQueryDto = z.infer<typeof fallSummaryQuerySchema>;
/** The period both the list and the summary filter on. */
export type FallRange = Pick<FallSummaryQueryDto, 'since' | 'until'>;
export type ReviewFallDto = z.infer<typeof reviewFallSchema>;
export type CameraFallParam = z.infer<typeof cameraFallParamSchema>;
export type CameraFallDto = z.infer<typeof cameraFallSchema>;
export type CameraFallSnapshotParam = z.infer<
  typeof cameraFallSnapshotParamSchema
>;
export type CameraFallSnapshotDto = z.infer<typeof cameraFallSnapshotSchema>;

export interface FallCursor {
  detectedAt: Date;
  id: string;
}
