import { z } from 'zod';

export const dobChangeRequestParamSchema = z
  .object({ requestId: z.string().uuid() })
  .strict();

export const rejectDobDecisionSchema = z
  .object({ reason: z.string().trim().max(500).optional() })
  .strict()
  .default({});
/** Approval takes no body; rejection optionally records a reason. */
export const emptyDobDecisionSchema = z.object({}).strict().default({});

export type DobChangeRequestParam = z.infer<typeof dobChangeRequestParamSchema>;
