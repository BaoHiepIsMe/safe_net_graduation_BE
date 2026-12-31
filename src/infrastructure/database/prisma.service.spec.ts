import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaService } from './prisma.service';
import { PrismaClient } from '../../generated/prisma/client';

jest.mock('@prisma/adapter-pg', () => ({ PrismaPg: jest.fn() }));
jest.mock('../../generated/prisma/client', () => ({
  PrismaClient: jest.fn(),
}));

describe('PrismaService connection budget', () => {
  it('passes the configured connection cap to the pg adapter', () => {
    new PrismaService(
      new ConfigService({
        database: { url: 'postgresql://localhost/test', poolMax: 3 },
      }),
    );
    expect(PrismaPg).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionString: 'postgresql://localhost/test',
        max: 3,
        connectionTimeoutMillis: 10000,
        keepAlive: true,
      }),
    );
    expect(PrismaClient).toHaveBeenCalledWith(
      expect.objectContaining({ transactionOptions: { maxWait: 10000 } }),
    );
  });
});
