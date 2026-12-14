import fs from 'node:fs';
import path from 'node:path';

const sql = fs.readFileSync(
  path.join(
    process.cwd(),
    'prisma/migrations/20261211090000_camera_auto_register/migration.sql',
  ),
  'utf8',
);

describe('Camera auto-register migration', () => {
  it('adds gateway fields with checks and a unique device id', () => {
    for (const column of [
      '"vendor"',
      '"register_device_id"',
      '"serial_number"',
      '"model"',
      '"connection_status"',
      '"pairing_expires_at"',
    ]) {
      expect(sql).toContain(`ADD COLUMN ${column}`);
    }
    expect(sql).toContain('"cameras_vendor_check"');
    expect(sql).toContain('"cameras_gateway_fields_check"');
    expect(sql).toContain(
      'CREATE UNIQUE INDEX "cameras_register_device_id_key"',
    );
  });

  it('stores no camera password or stream credential', () => {
    expect(sql).not.toMatch(/ADD COLUMN "[a-z_]*(password|secret|credential)/i);
  });

  it('keeps watched members in the camera family, backend-only', () => {
    expect(sql).toContain('CREATE TABLE "public"."camera_monitored_members"');
    expect(sql).toContain('"trg_camera_monitored_members_family"');
    expect(sql).toContain(
      'ALTER TABLE "public"."camera_monitored_members" FORCE ROW LEVEL SECURITY',
    );
    expect(sql).toContain(
      'REVOKE ALL ON TABLE "public"."camera_monitored_members" FROM anon, authenticated',
    );
  });

  it('lets only camera falls go without a member, idempotent per camera', () => {
    expect(sql).toContain('ALTER COLUMN "member_id" DROP NOT NULL');
    expect(sql).toContain(
      'CHECK ("member_id" IS NOT NULL OR "source_type" = \'camera\')',
    );
    expect(sql).toContain('"fall_events_camera_request_key"');
  });

  it('contains no destructive data or schema operation', () => {
    expect(sql).not.toMatch(/DROP\s+(TABLE|SCHEMA|COLUMN)/i);
    expect(sql).not.toMatch(/TRUNCATE|DELETE\s+FROM|DISABLE\s+ROW\s+LEVEL/i);
  });
});
