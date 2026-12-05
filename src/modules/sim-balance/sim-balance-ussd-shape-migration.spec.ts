import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const sql = readFileSync(
  join(
    __dirname,
    '../../../prisma/migrations/20261207100000_sim_balance_ussd_shape/migration.sql',
  ),
  'utf8',
);

describe('sim balance USSD shape migration', () => {
  it('adds a short nullable shape column', () => {
    expect(sql).toMatch(
      /ALTER TABLE "public"\."sim_balance_checks"\s+ADD COLUMN "ussd_shape" VARCHAR\(160\);/,
    );
  });

  it('only failed checks keep a shape, and it holds no digits', () => {
    expect(sql).toContain(`"status" = 'failed' AND "ussd_shape" !~ '[0-9]'`);
  });

  it('does not open the table to clients', () => {
    expect(sql).not.toMatch(/\bGRANT\b|CREATE POLICY|DISABLE ROW LEVEL/i);
  });
});
