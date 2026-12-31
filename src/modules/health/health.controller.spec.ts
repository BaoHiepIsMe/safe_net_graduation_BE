import { Test } from '@nestjs/testing';
import { HealthController } from './health.controller';
import { DATABASE_CHECK_TIMEOUT_MS, HealthService } from './health.service';
import { ServiceUnavailableError } from '../../common/errors/app.error';
import { HealthRepository } from './health.repository';

async function controller(checkDatabaseConnection: () => Promise<void>) {
  const module = await Test.createTestingModule({
    controllers: [HealthController],
    providers: [
      HealthService,
      { provide: HealthRepository, useValue: { checkDatabaseConnection } },
    ],
  }).compile();
  return module.get(HealthController);
}

describe('HealthController', () => {
  it('reports liveness without claiming dependency readiness', async () => {
    const checkDatabase = jest.fn();
    const result = (await controller(checkDatabase)).getLiveness();
    expect(result.status).toBe('ok');
    expect(result).not.toHaveProperty('dependencies');
    expect(checkDatabase).not.toHaveBeenCalled();
  });

  it('reports health once the database answers', async () => {
    const health = await controller(() => Promise.resolve());
    await expect(health.getHealth()).resolves.toMatchObject({
      status: 'ok',
      version: '1.0.0',
      dependencies: { database: 'available' },
    });
    await expect(health.getReadiness()).resolves.toMatchObject({
      status: 'ready',
    });
  });

  it.each(['getHealth', 'getReadiness'] as const)(
    '%s fails with a sanitized error when the database is unavailable',
    async (check) => {
      const health = await controller(() =>
        Promise.reject(new Error('secret DB text')),
      );
      await expect(health[check]()).rejects.toBeInstanceOf(
        ServiceUnavailableError,
      );
    },
  );

  it('does not wait for a database that never answers', async () => {
    const health = await controller(() => new Promise(() => {}));
    jest.useFakeTimers();
    try {
      const answer = expect(health.getHealth()).rejects.toBeInstanceOf(
        ServiceUnavailableError,
      );
      await jest.advanceTimersByTimeAsync(DATABASE_CHECK_TIMEOUT_MS);
      await answer;
    } finally {
      jest.useRealTimers();
    }
  });
});
