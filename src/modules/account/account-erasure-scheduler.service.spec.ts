import { AccountErasureSchedulerService } from './account-erasure-scheduler.service';

function setup(due = ['u1', 'u2']) {
  const steps: string[] = [];
  const repository = {
    due: jest.fn().mockResolvedValue(due),
    mediaPaths: jest.fn().mockResolvedValue({ chat: ['c/u/a.jpg'], falls: [] }),
    erase: jest.fn((id: string) => {
      steps.push(`erase ${id}`);
      return Promise.resolve(true);
    }),
  };
  const deleteUser = jest.fn((id: string) => {
    steps.push(`auth ${id}`);
    return Promise.resolve<{ error: Error | null }>({ error: null });
  });
  const remove = jest.fn((paths: string[]) => {
    steps.push(`files ${paths.join()}`);
    return Promise.resolve<{ error: Error | null }>({ error: null });
  });
  const service = new AccountErasureSchedulerService(
    repository as never,
    {
      getAdminAuthClient: () => ({
        auth: { admin: { deleteUser } },
        storage: { from: () => ({ remove }) },
      }),
    } as never,
  );
  return { repository, deleteUser, remove, service, steps };
}

describe('AccountErasureSchedulerService', () => {
  it('ends the sign-in first and the records last', async () => {
    const { service, steps, deleteUser } = setup(['u1']);
    await service.runDue();
    expect(deleteUser).toHaveBeenCalledWith('u1', true);
    expect(steps).toEqual([
      'auth u1',
      'files u1/avatar.jpg',
      'files c/u/a.jpg',
      'erase u1',
    ]);
  });

  it('leaves a failed account waiting and still handles the next', async () => {
    const { service, repository, remove } = setup();
    remove.mockResolvedValueOnce({ error: new Error('storage down') });
    await service.runDue();
    expect(repository.erase).toHaveBeenCalledTimes(1);
    expect(repository.erase).toHaveBeenCalledWith('u2', expect.any(Date));
  });
});
