import { createPhoneCommandSchema } from './phone-management.dto';

const REQUEST = '7d0f5d26-5d0e-4a39-9a3a-0f4b2a8a7a11';

describe('createPhoneCommandSchema', () => {
  it('accepts stop_ring without a message', () => {
    expect(
      createPhoneCommandSchema.safeParse({
        clientRequestId: REQUEST,
        commandType: 'stop_ring',
      }).success,
    ).toBe(true);
  });

  it('refuses a message on stop_ring and unknown types', () => {
    expect(
      createPhoneCommandSchema.safeParse({
        clientRequestId: REQUEST,
        commandType: 'stop_ring',
        message: 'x',
      }).success,
    ).toBe(false);
    expect(
      createPhoneCommandSchema.safeParse({
        clientRequestId: REQUEST,
        commandType: 'wipe',
      }).success,
    ).toBe(false);
  });
});
