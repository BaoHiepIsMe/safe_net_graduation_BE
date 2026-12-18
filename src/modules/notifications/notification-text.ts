/** Resolve the recipient's language once, alongside their existing push preferences.
 * The inbox, realtime event and all delivery retries share the stored text. */
export const notificationSettings = {
  select: { language: true, pushNotificationsEnabled: true },
} as const;

type Text = { title: string; message: string };

export function recipientText(
  language: string | null | undefined,
  input: Text & { english?: Text },
): Text {
  const { title, message } =
    language === 'en' && input.english ? input.english : input;
  return { title, message };
}
