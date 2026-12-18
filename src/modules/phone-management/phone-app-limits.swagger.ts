const dateTime = { type: 'string', format: 'date-time' };
const timeOfDay = {
  type: 'string',
  pattern: '^([01]\\d|2[0-3]):[0-5]\\d$',
  example: '20:00',
};

export const phoneAppLimitDataSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', format: 'uuid' },
    familyId: { type: 'string', format: 'uuid' },
    memberId: { type: 'string', format: 'uuid' },
    appPackage: { type: 'string', example: 'com.google.android.youtube' },
    appName: { type: 'string', nullable: true, example: 'YouTube' },
    dailyLimitMinutes: {
      type: 'integer',
      minimum: 1,
      maximum: 1440,
      nullable: true,
      description: 'Foreground minutes a day, counted on the phone.',
    },
    lockAfter: {
      ...timeOfDay,
      nullable: true,
      description:
        'Phone-local time from which the app stays closed until midnight.',
    },
    isActive: { type: 'boolean' },
    createdAt: dateTime,
    updatedAt: dateTime,
  },
};

export const phoneAppLimitBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['dailyLimitMinutes', 'lockAfter'],
  description: 'At least one of dailyLimitMinutes or lockAfter is non-null.',
  properties: {
    appName: { type: 'string', minLength: 1, maxLength: 100, nullable: true },
    dailyLimitMinutes: {
      type: 'integer',
      minimum: 1,
      maximum: 1440,
      nullable: true,
    },
    lockAfter: { ...timeOfDay, nullable: true },
  },
};

export const phoneAppLimitSuccessSchema = {
  type: 'object',
  properties: {
    success: { type: 'boolean' },
    data: phoneAppLimitDataSchema,
  },
};

export const phoneAppLimitListSchema = {
  type: 'object',
  properties: {
    success: { type: 'boolean' },
    data: { type: 'array', items: phoneAppLimitDataSchema },
  },
};
