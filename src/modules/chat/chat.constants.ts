export const CHAT_DEFAULT_LIMIT = 30;
export const CHAT_MAX_LIMIT = 100;
export const CHAT_MAX_GROUP_MEMBERS = 100;
export const CHAT_MAX_MESSAGE_LENGTH = 4000;
export const CHAT_TRANSACTION_RETRY_LIMIT = 3;
export const MESSAGE_CREATED_EVENT = 'message.created';
export const MESSAGE_TYPING_EVENT = 'message.typing';
export const MESSAGE_SEEN_EVENT = 'message.seen';
export const MESSAGE_DELIVERED_EVENT = 'message.delivered';
export const MESSAGE_REACTION_EVENT = 'message.reaction';
export const MESSAGE_DELETED_EVENT = 'message.deleted';
export const CHAT_ALLOWED_REACTION_EMOJIS = [
  '❤️',
  '😆',
  '😮',
  '😢',
  '😡',
  '👍',
] as const;
export const MESSAGE_TYPING_MAX_PER_WINDOW = 5;
export const MESSAGE_TYPING_WINDOW_MS = 1000;
export const NOTIFICATION_SOURCE_MESSAGE = 'message';
/** Replaces an unsent message's text in the DB (content stays non-empty). */
export const UNSENT_MESSAGE_PLACEHOLDER = 'Tin nhắn đã được thu hồi';
export const CHAT_MEDIA_BUCKET = 'chat-media';
export const CHAT_MEDIA_MAX_BYTES = 10 * 1024 * 1024;
export const CHAT_MEDIA_DOWNLOAD_TTL_SECONDS = 3600;
export const CHAT_AUDIO_MAX_DURATION_MS = 120_000;

export const CHAT_ALLOWED_IMAGE_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export const CHAT_ALLOWED_AUDIO_MIME: Record<string, string> = {
  'audio/mp4': 'm4a',
  'audio/m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
};
