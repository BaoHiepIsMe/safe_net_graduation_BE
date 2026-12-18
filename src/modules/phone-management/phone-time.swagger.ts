import { successSchema } from '../../common/swagger/api-docs';

export const phoneTimeDataSchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'id',
    'memberId',
    'familyId',
    'memberName',
    'minutes',
    'status',
    'reason',
    'expiresAt',
    'createdAt',
    'decidedAt',
    'decidedByName',
    'canDecide',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    memberId: { type: 'string', format: 'uuid' },
    familyId: { type: 'string', format: 'uuid' },
    memberName: { type: 'string', nullable: true },
    minutes: { type: 'integer', enum: [15] },
    status: {
      type: 'string',
      enum: ['pending', 'approved', 'rejected', 'expired'],
    },
    reason: { type: 'string', nullable: true, maxLength: 500 },
    expiresAt: { type: 'string', format: 'date-time' },
    createdAt: { type: 'string', format: 'date-time' },
    decidedAt: { type: 'string', format: 'date-time', nullable: true },
    decidedByName: { type: 'string', nullable: true },
    canDecide: { type: 'boolean' },
  },
};
export const phoneTimeSuccessSchema = successSchema(phoneTimeDataSchema);
export const phoneTimeOverviewSchema = successSchema({
  type: 'object',
  required: ['canRequest', 'requests'],
  properties: {
    canRequest: { type: 'boolean' },
    requests: { type: 'array', maxItems: 100, items: phoneTimeDataSchema },
  },
});
