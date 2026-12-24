import { ErrorCode } from '../../common/constants/error-codes';
import { SessionsService } from './sessions.service';

const user = { id: 'u1', sessionId: 's1' };

function setup() {
  const repository = {
    listDevices: jest.fn(),
    countUnidentified: jest.fn().mockResolvedValue(0),
    revokeDevice: jest.fn(),
    revokeAll: jest.fn().mockResolvedValue(['s2', 's3']),
  };
  const supabase = { invalidateSessions: jest.fn() };
  const realtime = { disconnectSessions: jest.fn() };
  const service = new SessionsService(
    repository as never,
    supabase as never,
    realtime as never,
  );
  return { repository, supabase, realtime, service };
}

describe('SessionsService', () => {
  it('puts this device first and never exposes session ids', async () => {
    const { service, repository } = setup();
    repository.listDevices.mockResolvedValue([
      { id: 'd2', sessionId: 's2' },
      { id: 'd1', sessionId: 's1' },
    ]);
    repository.countUnidentified.mockResolvedValue(3);
    await expect(service.list(user)).resolves.toEqual({
      devices: [
        { id: 'd1', isCurrent: true },
        { id: 'd2', isCurrent: false },
      ],
      unidentifiedSessions: 3,
    });
  });

  it('closes the cached token and socket of a signed-out device', async () => {
    const { service, repository, supabase, realtime } = setup();
    repository.revokeDevice.mockResolvedValue(['s2']);
    await service.signOutDevice(user, 'd2');
    expect(repository.revokeDevice).toHaveBeenCalledWith('u1', 'd2', 's1');
    expect(supabase.invalidateSessions).toHaveBeenCalledWith(['s2']);
    expect(realtime.disconnectSessions).toHaveBeenCalledWith(['s2']);
  });

  it.each([
    ['current', ErrorCode.SESSION_IS_CURRENT],
    [null, ErrorCode.DEVICE_NOT_FOUND],
  ])('refuses when the device is %s', async (outcome, code) => {
    const { service, repository, realtime } = setup();
    repository.revokeDevice.mockResolvedValue(outcome);
    await expect(service.signOutDevice(user, 'd1')).rejects.toMatchObject({
      code,
    });
    expect(realtime.disconnectSessions).not.toHaveBeenCalled();
  });

  it('keeps the calling session when signing out the others', async () => {
    const { service, repository } = setup();
    await service.signOutOthers(user);
    expect(repository.revokeAll).toHaveBeenCalledWith('u1', 's1');
  });

  it('never treats a caller without a session id as "another device"', async () => {
    const { service, repository } = setup();
    await expect(service.signOutOthers({ id: 'u1' })).rejects.toMatchObject({
      code: ErrorCode.UNAUTHORIZED,
    });
    expect(repository.revokeAll).not.toHaveBeenCalled();
  });
});
