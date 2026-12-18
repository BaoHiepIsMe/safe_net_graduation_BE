/** Phone policies use the same Vietnamese calendar as age/family rules. */
export function phoneDay(now = new Date()) {
  const key = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const start = new Date(`${key}T00:00:00+07:00`);
  return {
    key,
    date: new Date(`${key}T00:00:00Z`),
    start,
    end: new Date(start.getTime() + 86400000),
  };
}

export function phoneLimitStage(
  usedSeconds: number,
  limitMinutes: number | null,
) {
  if (limitMinutes == null) return null;
  const remaining = limitMinutes * 60 - usedSeconds;
  return remaining <= 0 ? 'exhausted' : remaining <= 900 ? 'near' : null;
}
