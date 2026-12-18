import { readFileSync } from 'node:fs';
import { join } from 'node:path';
describe('notification detail migration', () => {
  it('adds nullable note and measured SIM context without fabricating old data', () => {
    const sql = readFileSync(
      join(
        __dirname,
        '../../../prisma/migrations/20261217110000_notification_detail_data/migration.sql',
      ),
      'utf8',
    );
    for (const column of [
      'note',
      'checked_at',
      'sim_slot',
      'carrier_name',
      'ussd_code',
    ])
      expect(sql).toContain(`"${column}"`);
    expect(sql).not.toMatch(/\bDROP\b|\bUPDATE\s+"/i);
    expect(sql).toContain('TIMESTAMPTZ');
  });
});
