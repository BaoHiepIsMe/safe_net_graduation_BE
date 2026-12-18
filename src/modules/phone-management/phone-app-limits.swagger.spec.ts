import {
  phoneAppLimitBodySchema,
  phoneAppLimitDataSchema,
} from './phone-app-limits.swagger';

describe('Phone app limits Swagger contracts', () => {
  it('documents the phone-local lock-after semantics', () => {
    expect(phoneAppLimitDataSchema.properties.lockAfter.description).toContain(
      'until midnight',
    );
    expect(phoneAppLimitBodySchema.required).toEqual([
      'dailyLimitMinutes',
      'lockAfter',
    ]);
  });

  it('contains no transport secrets or surveillance fields', () => {
    for (const field of ['fcmToken', 'installationId', 'screenContent']) {
      expect(phoneAppLimitDataSchema.properties).not.toHaveProperty(field);
    }
  });
});
