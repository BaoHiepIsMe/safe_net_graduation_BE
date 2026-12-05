import { VIETNAM_TIME_ZONE } from '../../common/utils/age.util';
import { SOS_LATE_DELIVERY_THRESHOLD_MS } from '../sos/sos.constants';

const clockFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: VIETNAM_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/**
 * The SOS alert text. An SOS the phone could only send late (it had no
 * internet) says when it was pressed, so family do not take an old alarm
 * for a fresh one.
 */
export function sosAlertMessage(
  displayName: string,
  pressedAt: Date | null,
  triggeredAt: Date,
): string {
  if (
    pressedAt &&
    triggeredAt.getTime() - pressedAt.getTime() >=
      SOS_LATE_DELIVERY_THRESHOLD_MS
  ) {
    return `${displayName} cần trợ giúp (bấm SOS lúc ${clockFormatter.format(pressedAt)}, gửi trễ do mất mạng).`;
  }
  return `${displayName} cần trợ giúp.`;
}
