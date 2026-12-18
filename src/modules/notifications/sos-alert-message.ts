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
  english = false,
): string {
  if (
    pressedAt &&
    triggeredAt.getTime() - pressedAt.getTime() >=
      SOS_LATE_DELIVERY_THRESHOLD_MS
  ) {
    const time = clockFormatter.format(pressedAt);
    if (english)
      return `${displayName} needs help (SOS pressed at ${time}, delayed due to loss of connection).`;
    return `${displayName} cần trợ giúp (bấm SOS lúc ${time}, gửi trễ do mất mạng).`;
  }
  return english
    ? `${displayName} needs help.`
    : `${displayName} cần trợ giúp.`;
}
