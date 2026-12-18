import { VIETNAM_TIME_ZONE } from '../../common/utils/age.util';

const clockFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: VIETNAM_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/**
 * The line after "X đã rời Y": when they left and the phone's battery at
 * that point, e.g. "Rời lúc 16:45 · Pin 78%". The battery part is left out
 * when the location carried none.
 */
export function geofenceExitDetail(
  detectedAt: Date,
  batteryLevel: number | null | undefined,
  english = false,
): string {
  const time = clockFormatter.format(detectedAt);
  const parts = [english ? `Left at ${time}` : `Rời lúc ${time}`];
  if (
    typeof batteryLevel === 'number' &&
    Number.isFinite(batteryLevel) &&
    batteryLevel >= 0 &&
    batteryLevel <= 100
  ) {
    const level = Math.round(batteryLevel);
    parts.push(english ? `Battery ${level}%` : `Pin ${level}%`);
  }
  return parts.join(' · ');
}
