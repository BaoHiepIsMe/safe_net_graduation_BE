import { DeviceChangeNoticesService } from './device-change-notices.service';

const at = new Date('2026-12-24T03:00:00Z');
const user = { id: 'u1', sessionId: 'new' };

function setup() {
  const calls: string[] = [];
  const log = (name: string, result?: unknown) =>
    jest.fn().mockImplementation(() => {
      calls.push(name);
      return Promise.resolve(result);
    });
  const repository = {
    listOtherDevices: log('list', [
      { sessionId: 'old', fcmToken: 'token' },
      { sessionId: null, fcmToken: null },
    ]),
  };
  const sessions = { signOutOthers: log('signOut') };
  const realtime = { emitToSession: log('event') };
  const firebase = { sendDataMessage: log('push') };
  const emails = { queueDeviceChanged: log('email') };
  const notifications = { processDeviceChanged: log('managers') };
  const service = new DeviceChangeNoticesService(
    repository as never,
    sessions as never,
    realtime as never,
    firebase as never,
    emails as never,
    notifications as never,
  );
  return {
    calls,
    repository,
    sessions,
    realtime,
    firebase,
    emails,
    notifications,
    service,
  };
}

describe('DeviceChangeNoticesService', () => {
  it('tells the old device why before its socket closes, then pushes', async () => {
    const { service, calls, realtime, firebase } = setup();
    await service.signOutOthers(user, { deviceName: 'Pixel 9', at });
    expect(calls).toEqual(['list', 'event', 'signOut', 'push']);
    const data = { deviceName: 'Pixel 9', replacedAt: at.toISOString() };
    expect(realtime.emitToSession).toHaveBeenCalledWith(
      'old',
      'session.replaced',
      data,
    );
    expect(firebase.sendDataMessage).toHaveBeenCalledWith({
      token: 'token',
      data: { type: 'session_replaced', userId: 'u1', ...data },
      androidPriority: 'high',
    });
  });

  it('ends leftover sessions of the same device in silence', async () => {
    const { service, calls } = setup();
    await service.signOutOthers(user, null);
    expect(calls).toEqual(['signOut']);
  });

  it('e-mails only when a device was signed out, and never lets one failure stop the rest', async () => {
    const { service, emails, notifications } = setup();
    const input = {
      userId: 'u1',
      sessionId: 'new',
      deviceName: 'Pixel 9',
      at,
    };
    await service.announce({ ...input, replaced: null });
    expect(emails.queueDeviceChanged).not.toHaveBeenCalled();
    expect(notifications.processDeviceChanged).toHaveBeenCalledWith('new');

    emails.queueDeviceChanged.mockRejectedValue(new Error('db'));
    await service.announce({ ...input, replaced: { deviceName: null } });
    expect(notifications.processDeviceChanged).toHaveBeenCalledTimes(2);
  });
});
