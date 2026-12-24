import { updateProfileSchema } from './dto/profile.dto';
import { emptyDobDecisionSchema } from './dob-change/dob-change.dto';
import { deviceHeartbeatSchema } from '../devices/dto/device.dto';
import { approveJoinRequestSchema } from '../families/dto/family.dto';

describe('Mobile request validation', () => {
  it('rejects future birth dates', () => {
    expect(
      updateProfileSchema.safeParse({ dateOfBirth: '2099-01-01' }).success,
    ).toBe(false);
  });
  it('allows an omitted body but rejects unexpected fields', () => {
    for (const schema of [
      emptyDobDecisionSchema,
      deviceHeartbeatSchema,
      approveJoinRequestSchema,
    ]) {
      expect(schema.parse(undefined)).toEqual({});
      expect(schema.safeParse({ unknown: true }).success).toBe(false);
    }
  });
});
