import { successSchema } from '../../common/swagger/api-docs';
import { DELETION_REASONS } from './account.constants';

const nullableDate = { type: 'string', format: 'date-time', nullable: true };
const nullableNumber = { type: 'number', nullable: true };
const password = {
  type: 'string',
  format: 'password',
  minLength: 1,
  maxLength: 128,
};
const channel = { type: 'string', enum: ['email', 'phone'] };
const contactValue = {
  type: 'string',
  description: 'Email, hoặc số điện thoại quốc tế, ví dụ +84912345678',
};

export const accountSecuritySchema = successSchema({
  type: 'object',
  properties: {
    email: { type: 'string', nullable: true },
    phoneNumber: { type: 'string', nullable: true },
    emailVerified: { type: 'boolean' },
    phoneVerified: { type: 'boolean' },
    passwordChangedAt: nullableDate,
    ownedFamilies: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
        },
      },
    },
  },
});

export const signedInDevicesSchema = successSchema({
  type: 'object',
  properties: {
    devices: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          deviceName: { type: 'string', nullable: true },
          platform: { type: 'string', enum: ['android', 'ios'] },
          operatingSystem: { type: 'string', nullable: true },
          lastSeenAt: { type: 'string', format: 'date-time' },
          signedInAt: nullableDate,
          latitude: nullableNumber,
          longitude: nullableNumber,
          isCurrent: { type: 'boolean' },
        },
      },
    },
    unidentifiedSessions: {
      type: 'integer',
      description: 'Phiên khác còn hiệu lực nhưng chưa thiết bị nào báo về',
    },
  },
});

export const contactChangeBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['channel', 'value', 'password'],
  properties: { channel, value: contactValue, password },
};

export const contactChangeStatusSchema = successSchema({
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['code_sent', 'changed'] },
    resendAfterSeconds: { type: 'integer' },
  },
});

export const confirmContactChangeBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['channel', 'value', 'code'],
  properties: {
    channel,
    value: contactValue,
    code: { type: 'string', pattern: '^\\d{6}$' },
    sentToCurrent: {
      type: 'boolean',
      description: 'Chỉ cho email: mã này được gửi tới email hiện tại',
    },
  },
};

export const contactConfirmStatusSchema = successSchema({
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['changed', 'current_code_required'] },
  },
});

export const accountDeletionBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['password'],
  properties: {
    password,
    reason: { type: 'string', enum: [...DELETION_REASONS] },
  },
};

export const accountDeletionSuccessSchema = successSchema({
  type: 'object',
  properties: { deletionDueAt: { type: 'string', format: 'date-time' } },
});

export const accountExportSchema = successSchema({
  type: 'object',
  properties: {
    exportedAt: { type: 'string', format: 'date-time' },
    truncated: {
      type: 'array',
      items: { type: 'string' },
      description: 'Các mục chỉ gồm những dòng mới nhất vì quá dài',
    },
  },
  additionalProperties: true,
});
