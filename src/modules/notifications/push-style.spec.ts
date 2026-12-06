import { pushIdsOf, pushStyleOf } from './push-style';

describe('pushStyleOf', () => {
  it.each(['sos_alert', 'fall_detected', 'sos_sms_failed'])(
    'lets the Android app draw %s as a full-screen alarm',
    (type) => {
      expect(pushStyleOf(type)).toEqual({
        channelId: 'emergency',
        urgent: true,
        dataOnlyOnAndroid: true,
      });
    },
  );

  it.each(['geofence_enter', 'geofence_exit', 'location_signal_lost'])(
    'sends %s urgently on the emergency channel',
    (type) => {
      expect(pushStyleOf(type)).toEqual({
        channelId: 'emergency',
        urgent: true,
        dataOnlyOnAndroid: false,
      });
    },
  );

  it('lets the app draw chat messages on Android', () => {
    expect(pushStyleOf('message')).toEqual({
      channelId: 'messages',
      urgent: false,
      dataOnlyOnAndroid: true,
    });
  });

  it('sends incoming calls urgently on the calls channel', () => {
    expect(pushStyleOf('call_incoming')).toMatchObject({
      channelId: 'calls',
      urgent: true,
    });
  });

  it('sends due reminders with high priority on the reminders channel', () => {
    expect(pushStyleOf('reminder')).toEqual({
      channelId: 'reminders',
      urgent: true,
      dataOnlyOnAndroid: false,
    });
  });

  it.each([
    'family_join_request',
    'care_recipient_left',
    'sim_balance_low',
    'x',
  ])('puts %s on the reminders channel', (type) => {
    expect(pushStyleOf(type)).toEqual({
      channelId: 'reminders',
      urgent: false,
      dataOnlyOnAndroid: false,
    });
  });
});

describe('pushIdsOf', () => {
  it('uses the SOS event as the main id and drops non-id metadata', () => {
    expect(
      pushIdsOf('sos_alert', 'n-1', {
        sosEventId: 'sos-1',
        latitude: 10.5,
        message: 'help',
      }),
    ).toEqual({ sosEventId: 'sos-1', id: 'sos-1' });
  });

  it('uses the geofence, reminder and conversation as main ids', () => {
    expect(pushIdsOf('geofence_exit', 'n', { geofenceId: 'g' }).id).toBe('g');
    expect(
      pushIdsOf('reminder', 'n', { reminderId: 'r', reminderLogId: 'l' }),
    ).toEqual({ reminderId: 'r', reminderLogId: 'l', id: 'r' });
    expect(pushIdsOf('message', 'n', { conversationId: 'c' }).id).toBe('c');
    expect(
      pushIdsOf('sos_sms_failed', 'n', { sosEventId: 's', dispatchId: 'd' }).id,
    ).toBe('s');
  });

  it('carries the member and uses it for lost signal; the fall for falls', () => {
    expect(
      pushIdsOf('location_signal_lost', 'n', {
        memberId: 'm',
        latitude: 1,
        reason: 'no_connection',
      }),
    ).toEqual({ memberId: 'm', id: 'm' });
    expect(
      pushIdsOf('geofence_exit', 'n', { geofenceId: 'g', memberId: 'm' }),
    ).toEqual({ geofenceId: 'g', memberId: 'm', id: 'g' });
    expect(
      pushIdsOf('fall_detected', 'n', { fallEventId: 'f', memberId: 'm' }),
    ).toEqual({ fallEventId: 'f', memberId: 'm', id: 'f' });
  });

  it('falls back to the notification id', () => {
    expect(pushIdsOf('family_role_changed', 'n-1', null)).toEqual({
      id: 'n-1',
    });
    expect(pushIdsOf('sos_alert', 'n-1', { sosEventId: '' })).toEqual({
      id: 'n-1',
    });
  });
});
