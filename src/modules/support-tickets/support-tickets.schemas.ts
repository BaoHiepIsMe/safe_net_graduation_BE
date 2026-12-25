import { z } from 'zod';
import {
  carriesSecret,
  characters,
  cleanText,
} from '../../common/text/sensitive-text';
import {
  TICKET_CATEGORIES,
  TICKET_TEXT_MAX,
  TICKET_TEXT_MIN,
} from './support-tickets.constants';

/** What a person writes in a ticket. Passwords and codes are turned away. */
export const ticketText = (min = 1) =>
  z
    .string()
    .max(4 * TICKET_TEXT_MAX)
    .transform(cleanText)
    .refine((text) => characters(text) >= min, {
      message: `Hãy viết ít nhất ${min} ký tự`,
    })
    .refine((text) => characters(text) <= TICKET_TEXT_MAX, {
      message: `Nội dung dài tối đa ${TICKET_TEXT_MAX} ký tự`,
    })
    .refine((text) => !carriesSecret(text), {
      message:
        'Đừng gửi mật khẩu, mã PIN hay mã xác thực. SafeNet không bao giờ hỏi các mã này',
    });

export const createTicketSchema = z.strictObject({
  clientRequestId: z.uuid(),
  category: z.enum(TICKET_CATEGORIES),
  description: ticketText(TICKET_TEXT_MIN),
});
export type CreateTicketDto = z.infer<typeof createTicketSchema>;

export const ticketMessageSchema = z.strictObject({
  clientRequestId: z.uuid(),
  body: ticketText(),
});
export type TicketMessageDto = z.infer<typeof ticketMessageSchema>;
