import { z } from 'zod';

export const dobChangeRequestParamSchema = z
  .object({ requestId: z.string().uuid() })
  .strict();

/** Approve and reject take no body. */
export const emptyDobDecisionSchema = z.object({}).strict();

export type DobChangeRequestParam = z.infer<typeof dobChangeRequestParamSchema>;
