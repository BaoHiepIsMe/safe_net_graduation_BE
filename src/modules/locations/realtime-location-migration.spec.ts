import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('Realtime accurate location tracking migration', () => {
  const sql = readFileSync(
    join(
      process.cwd(),
      'prisma',
      'migrations',
      '20261213090000_realtime_accurate_location_tracking',
      'migration.sql',
    ),
    'utf8',
  );

  it('adds single primary tracking device column, backfill, and partial unique index', () => {
    expect(sql).toContain('is_primary_tracking');
    expect(sql).toContain('idx_devices_one_primary_per_user');
    expect(sql).toContain(
      'WHERE ("is_active" = true AND "is_primary_tracking" = true)',
    );
  });

  it('adds speed and heading telemetry with constraints on current_locations', () => {
    expect(sql).toContain('current_locations');
    expect(sql).toContain('current_locations_speed_nonnegative');
    expect(sql).toContain('current_locations_heading_range');
  });

  it('preserves tables, schemas, data, RLS and functions', () => {
    expect(sql).not.toMatch(/DROP\s+(TABLE|SCHEMA)/i);
    expect(sql).not.toMatch(/TRUNCATE/i);
    expect(sql).not.toMatch(/DELETE\s+FROM/i);
    expect(sql).not.toMatch(/CREATE\s+TABLE/i);
    expect(sql).not.toMatch(/DISABLE\s+ROW\s+LEVEL\s+SECURITY/i);
  });
});
