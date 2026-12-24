import { z } from 'zod';
import {
  CHAT_ALLOWED_REACTION_EMOJIS,
  CHAT_AUDIO_MAX_DURATION_MS,
  CHAT_DEFAULT_LIMIT,
  CHAT_MAX_GROUP_MEMBERS,
  CHAT_MAX_LIMIT,
  CHAT_MAX_MESSAGE_LENGTH,
  CHAT_MEDIA_MAX_BYTES,
} from '../chat.constants';

const uuid = z.string().uuid();
const cursor = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(256)
  .optional();
const limit = z.coerce
  .number()
  .int()
  .min(1)
  .max(CHAT_MAX_LIMIT)
  .default(CHAT_DEFAULT_LIMIT);

export const familyParamSchema = z.object({ familyId: uuid }).strict();
export const conversationParamSchema = z
  .object({ conversationId: uuid })
  .strict();
export const conversationMemberParamSchema = z
  .object({ conversationId: uuid, memberId: uuid })
  .strict();
export const messageParamSchema = z.object({ messageId: uuid }).strict();
export const reactionSchema = z
  .object({ emoji: z.enum(CHAT_ALLOWED_REACTION_EMOJIS) })
  .strict();

export const createDirectSchema = z.object({ targetMemberId: uuid }).strict();
export const createGroupSchema = z
  .object({
    clientRequestId: z.string().uuid().toLowerCase().optional(),
    title: z.string().trim().min(1).max(100),
    memberIds: z
      .array(uuid)
      .min(1)
      .max(CHAT_MAX_GROUP_MEMBERS)
      .refine((values) => new Set(values).size === values.length, {
        message: 'Duplicate group members are not allowed',
      }),
  })
  .strict();
export const addGroupMemberSchema = z.object({ memberId: uuid }).strict();
export const renameGroupSchema = createGroupSchema.pick({ title: true });
export const editMessageSchema = z
  .object({ content: z.string().trim().min(1).max(CHAT_MAX_MESSAGE_LENGTH) })
  .strict();
export const forwardMessageSchema = z
  .object({ conversationId: uuid, clientMessageId: uuid })
  .strict();
export const pinMessageParamSchema = conversationParamSchema.extend({
  messageId: uuid,
});
export const conversationPreferenceSchema = z
  .object({
    pinned: z.boolean().optional(),
    mute: z.enum(['off', 'hour', 'eightHours', 'day', 'forever']).optional(),
    hidden: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'A preference is required');
export const startLocationShareSchema = z
  .object({ clientMessageId: uuid })
  .strict();

export const createAttachmentSchema = z
  .object({
    kind: z.enum(['image', 'audio']),
    contentType: z.string().trim().min(1).max(100),
    size: z.number().int().min(1).max(CHAT_MEDIA_MAX_BYTES),
  })
  .strict();

export const sendMessageSchema = z
  .object({
    clientMessageId: uuid,
    type: z.enum(['text', 'image', 'audio']).optional(),
    content: z.string().trim().max(CHAT_MAX_MESSAGE_LENGTH).optional(),
    mediaPath: z.string().trim().min(1).max(255).optional(),
    durationMs: z
      .number()
      .int()
      .min(0)
      .max(CHAT_AUDIO_MAX_DURATION_MS)
      .optional(),
    replyToMessageId: uuid.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const type = data.type ?? 'text';
    if (type === 'text') {
      if (!data.content || data.content.length < 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['content'],
          message: 'Content is required for text messages',
        });
      }
      if (data.mediaPath !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['mediaPath'],
          message: 'mediaPath is not allowed for text messages',
        });
      }
    } else if (!data.mediaPath) {
      ctx.addIssue({
        code: 'custom',
        path: ['mediaPath'],
        message: 'mediaPath is required for media messages',
      });
    }
  });

export const markReadSchema = z.object({ lastReadMessageId: uuid }).strict();

export const messageTypingSchema = z
  .object({
    conversationId: uuid,
  })
  .strict();

export const messageDeliveredSchema = z
  .object({
    conversationId: uuid,
    messageId: uuid,
  })
  .strict();

export const chatListQuerySchema = z.object({ limit, cursor }).strict();
export const chatSearchFilters = ['text', 'all', 'pinned'] as const;

/**
 * `text` (default) matches text messages only; `all` also matches shared
 * locations; `pinned` keeps the pinned ones. `since` is inclusive and `until`
 * exclusive. One conversation can be listed by pin or day without a `query`.
 */
export const chatSearchQuerySchema = chatListQuerySchema
  .extend({
    query: z.string().trim().min(1).max(150).optional(),
    conversationId: uuid.optional(),
    filter: z.enum(chatSearchFilters).default('text'),
    since: z.iso.datetime({ offset: true }).optional(),
    until: z.iso.datetime({ offset: true }).optional(),
  })
  .refine(
    (q) => q.query || (q.conversationId && (q.filter === 'pinned' || q.since)),
    { message: 'query is required', path: ['query'] },
  )
  .refine(
    (q) => !q.since || !q.until || Date.parse(q.since) < Date.parse(q.until),
    { message: 'since must be before until', path: ['since'] },
  );

export const chatSharedTypes = ['image', 'audio', 'location'] as const;

/**
 * `cursor` pages back to older messages; `after` returns the messages newer
 * than a message the client already has, so a reconnecting client only
 * fetches what it missed. `type` lists only the shared items of that kind.
 */
export const messageHistoryQuerySchema = z
  .object({
    limit,
    cursor,
    after: uuid.optional(),
    around: uuid.optional(),
    type: z.enum(chatSharedTypes).optional(),
  })
  .strict()
  .refine((q) => !q.type || (!q.after && !q.around), {
    message: 'type cannot be combined with after or around',
    path: ['type'],
  })
  .refine((q) => [q.cursor, q.after, q.around].filter(Boolean).length <= 1, {
    message: 'Use only one of cursor, after or around',
    path: ['cursor'],
  });

export type FamilyParam = z.infer<typeof familyParamSchema>;
export type ConversationParam = z.infer<typeof conversationParamSchema>;
export type ConversationMemberParam = z.infer<
  typeof conversationMemberParamSchema
>;
export type MessageParam = z.infer<typeof messageParamSchema>;
export type ReactionDto = z.infer<typeof reactionSchema>;
export type CreateDirectDto = z.infer<typeof createDirectSchema>;
export type CreateGroupDto = z.infer<typeof createGroupSchema>;
export type AddGroupMemberDto = z.infer<typeof addGroupMemberSchema>;
export type CreateAttachmentDto = z.infer<typeof createAttachmentSchema>;
export type SendMessageDto = z.infer<typeof sendMessageSchema>;
export type MarkReadDto = z.infer<typeof markReadSchema>;
export type MessageTypingDto = z.infer<typeof messageTypingSchema>;
export type MessageDeliveredDto = z.infer<typeof messageDeliveredSchema>;
export type ChatListQueryDto = z.infer<typeof chatListQuerySchema>;
export type MessageHistoryQueryDto = z.infer<typeof messageHistoryQuerySchema>;
export type ChatSearchQueryDto = z.infer<typeof chatSearchQuerySchema>;
export type ConversationPreferenceDto = z.infer<
  typeof conversationPreferenceSchema
>;

export interface ChatCursor {
  createdAt: Date;
  id: string;
  pinnedAt?: Date | null;
}
