import { applyDecorators } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import {
  ApiStandardErrors,
  successSchema,
} from '../../../common/swagger/api-docs';

const date = { type: 'string', format: 'date', nullable: true };

export const dobChangeRequestSchema = {
  type: 'object',
  required: [
    'id',
    'userId',
    'memberName',
    'status',
    'previousDateOfBirth',
    'requestedDateOfBirth',
    'becomesAdult',
    'expiresAt',
    'decidedAt',
    'decidedByName',
    'canDecide',
    'createdAt',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    userId: { type: 'string', format: 'uuid' },
    memberName: { type: 'string', nullable: true },
    status: {
      type: 'string',
      enum: ['pending', 'approved', 'rejected', 'cancelled', 'expired'],
    },
    previousDateOfBirth: date,
    requestedDateOfBirth: date,
    becomesAdult: {
      type: 'boolean',
      description: 'Ngày sinh mới làm người này đủ 18 tuổi.',
    },
    expiresAt: { type: 'string', format: 'date-time' },
    decidedAt: { type: 'string', format: 'date-time', nullable: true },
    decidedByName: { type: 'string', nullable: true },
    canDecide: {
      type: 'boolean',
      description: 'Người xem là người quản lý chăm sóc và yêu cầu còn mở.',
    },
    createdAt: { type: 'string', format: 'date-time' },
  },
};

const requestParam = ApiParam({ name: 'requestId', format: 'uuid' });

export function ApiGetDobChangeRequest() {
  return applyDecorators(
    ApiOperation({
      summary:
        'Xem yêu cầu sửa ngày sinh (người gửi hoặc người quản lý chăm sóc)',
    }),
    requestParam,
    ApiResponse({ status: 200, schema: successSchema(dobChangeRequestSchema) }),
    ApiStandardErrors(400, 401, 404, 429, 500),
  );
}

export function ApiDecideDobChangeRequest(approve: boolean) {
  return applyDecorators(
    ApiOperation({
      summary: approve
        ? 'Duyệt yêu cầu sửa ngày sinh (người quản lý chăm sóc)'
        : 'Từ chối yêu cầu sửa ngày sinh (người quản lý chăm sóc)',
    }),
    requestParam,
    ApiBody({
      schema: { type: 'object', additionalProperties: false, properties: {} },
    }),
    ApiResponse({ status: 200, schema: successSchema(dobChangeRequestSchema) }),
    ApiStandardErrors(400, 401, 404, 409, 429, 500),
  );
}
