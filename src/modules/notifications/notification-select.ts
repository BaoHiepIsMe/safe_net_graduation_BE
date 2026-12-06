/** Notification columns safe to return and emit (no delivery internals). */
export const safeNotificationSelect = {
  id: true,
  family_id: true,
  notification_type: true,
  title: true,
  message: true,
  metadata: true,
  is_read: true,
  read_at: true,
  created_at: true,
} as const;
