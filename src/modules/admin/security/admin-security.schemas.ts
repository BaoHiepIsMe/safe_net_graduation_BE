import { z } from 'zod';
import { normalizedPhoneNumberSchema } from '../../../common/schemas/profile.schema';
import { pageQuery, refSchema } from '../../../common/swagger/zod-body';
import { ticketText } from '../../support-tickets/support-tickets.schemas';

export const INCIDENT_KINDS = [
  'takeover',
  'code_abuse',
  'spam',
  'harassment',
  'impersonation',
  'appeal',
  'other',
] as const;
export const INCIDENT_STATUSES = [
  'new',
  'investigating',
  'confirmed',
  'dismissed',
  'closed',
] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

export const incidentsQuery = z.strictObject({
  ...pageQuery,
  status: z.enum(INCIDENT_STATUSES).optional(),
  kind: z.enum(INCIDENT_KINDS).optional(),
});
export type IncidentsQuery = z.infer<typeof incidentsQuery>;

export const escalateBody = z.strictObject({
  kind: z.enum(INCIDENT_KINDS),
  summary: ticketText(10),
});
export type EscalateDto = z.infer<typeof escalateBody>;

/** About totals, so none that would need an account. */
export const openIncidentBody = z.strictObject({
  kind: z.enum(['code_abuse', 'spam', 'other']),
  summary: ticketText(10),
});

export const incidentNoteBody = z.strictObject({ body: ticketText() });

export const incidentStatusBody = z.strictObject({
  from: z.enum(INCIDENT_STATUSES),
  status: z.enum(INCIDENT_STATUSES),
});

export const linkAccountBody = z.discriminatedUnion('by', [
  z.strictObject({
    by: z.literal('email'),
    value: z.string().trim().toLowerCase().pipe(z.email().max(150)),
  }),
  z.strictObject({
    by: z.literal('phone'),
    value: z
      .string()
      .trim()
      .transform((phone) => phone.replace(/^0/, '+84'))
      .pipe(normalizedPhoneNumberSchema),
  }),
]);

export const assignIncidentBody = z.strictObject({
  staff: refSchema('NV'),
  reason: z.enum(['workload', 'absence', 'conflict_of_interest', 'expertise']),
});

const common = {
  clientRequestId: z.uuid(),
  incident: refSchema('SC'),
  reasonCode: z.enum(['spam', 'harassment', 'impersonation', 'code_abuse']),
  /** For the approvers only; the user never sees it. */
  rationale: ticketText(10),
};
/** Every restriction ends: there is no level without a number of days. */
export const proposeRestrictionBody = z.discriminatedUnion('level', [
  z.strictObject({ ...common, level: z.literal('warning') }),
  z.strictObject({
    ...common,
    level: z.literal('feature'),
    feature: z.enum(['chat_send', 'family_invite']),
    days: z.number().int().min(1).max(30),
  }),
  z.strictObject({
    ...common,
    level: z.literal('suspension'),
    days: z.number().int().min(1).max(14),
  }),
  z.strictObject({
    ...common,
    level: z.literal('long_suspension'),
    days: z.number().int().min(15).max(180),
  }),
]);
export type ProposeRestrictionDto = z.infer<typeof proposeRestrictionBody>;

export const proposeLiftBody = z.strictObject({
  clientRequestId: z.uuid(),
  reasonCode: z.enum(['appeal_accepted', 'mistake', 'no_longer_needed']),
  rationale: ticketText(10),
});
export type ProposeLiftDto = z.infer<typeof proposeLiftBody>;

export const restrictionsQuery = z.strictObject({
  ...pageQuery,
  state: z.enum(['active', 'past']).optional(),
});
