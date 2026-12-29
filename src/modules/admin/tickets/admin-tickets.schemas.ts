import { z } from 'zod';
import { pageQuery, refSchema } from '../../../common/swagger/zod-body';
import {
  TICKET_CATEGORIES,
  TICKET_STATUSES,
} from '../../support-tickets/support-tickets.constants';
import { ticketText } from '../../support-tickets/support-tickets.schemas';

/** One or more kinds, separated by commas. */
const categories = z
  .string()
  .transform((value) => value.split(','))
  .pipe(z.array(z.enum(TICKET_CATEGORIES)).min(1).max(8));

export const queueQuery = z.strictObject({
  ...pageQuery,
  status: z.enum(TICKET_STATUSES).optional(),
  category: categories.optional(),
});
export type QueueQuery = z.infer<typeof queueQuery>;

export const ticketsQuery = queueQuery.extend({
  open: z.stringbool().default(false),
});
export type TicketsQuery = z.infer<typeof ticketsQuery>;

export const assignBody = z.strictObject({
  staff: refSchema('NV'),
  reason: z.enum(['workload', 'absence', 'conflict_of_interest', 'expertise']),
});
export type AssignDto = z.infer<typeof assignBody>;

export const replyBody = z.strictObject({
  clientRequestId: z.uuid(),
  body: ticketText(),
  status: z
    .enum(['in_progress', 'waiting_user', 'resolved'])
    .default('waiting_user'),
});
export type ReplyDto = z.infer<typeof replyBody>;

export const noteBody = z.strictObject({ body: ticketText() });

export const updateTicketBody = z
  .strictObject({
    /** The status the staff member was looking at. */
    from: z.enum(TICKET_STATUSES),
    status: z.enum(TICKET_STATUSES).optional(),
    priority: z.enum(['low', 'normal', 'high']).optional(),
  })
  .refine((dto) => dto.status || dto.priority, {
    message: 'Chọn trạng thái hoặc mức ưu tiên',
  });
export type UpdateTicketDto = z.infer<typeof updateTicketBody>;
