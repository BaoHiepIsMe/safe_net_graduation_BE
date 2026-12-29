export const TICKET_CATEGORIES = [
  'access',
  'verification',
  'app_error',
  'notifications',
  'privacy',
  'feedback',
  'complaint',
  'abuse',
] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

export const TICKET_STATUSES = [
  'new',
  'in_progress',
  'waiting_user',
  'resolved',
  'closed',
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

/** Someone locked out or in danger of abuse waits least. */
export const HIGH_PRIORITY: readonly TicketCategory[] = ['access', 'abuse'];

export const TICKET_TEXT_MAX = 2000;
export const TICKET_TEXT_MIN = 10;
/** Tickets one account may have open, and messages it may send a day. */
export const OPEN_TICKET_LIMIT = 5;
export const DAILY_MESSAGE_LIMIT = 50;
export const RESOLVED_CLOSES_AFTER_DAYS = 7;

export const TICKET_REPLY_NOTICE = 'support_reply';
