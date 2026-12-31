import { Injectable } from '@nestjs/common';
import { ServiceUnavailableError } from '../../common/errors/app.error';
import { HealthRepository } from './health.repository';

/** A health check must answer sooner than whoever asks gives up. */
export const DATABASE_CHECK_TIMEOUT_MS = 5_000;

@Injectable()
export class HealthService {
  constructor(private readonly repository: HealthRepository) {}

  checkLiveness() {
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      version: '1.0.0',
    };
  }

  /** The process is up and can reach its database. */
  async checkHealth() {
    await this.requireDatabase();
    return {
      ...this.checkLiveness(),
      dependencies: { database: 'available' },
    };
  }

  async checkReadiness() {
    await this.requireDatabase();
    return {
      status: 'ready',
      timestamp: new Date().toISOString(),
      dependencies: { database: 'available' },
    };
  }

  private async requireDatabase(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.repository.checkDatabaseConnection(),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new ServiceUnavailableError()),
            DATABASE_CHECK_TIMEOUT_MS,
          );
        }),
      ]);
    } catch (error) {
      if (error instanceof ServiceUnavailableError) throw error;
      throw new ServiceUnavailableError();
    } finally {
      clearTimeout(timer);
    }
  }
}
