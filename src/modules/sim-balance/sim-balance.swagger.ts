import { successSchema } from '../../common/swagger/api-docs';

export const reportSimBalanceBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['checkedOn'],
  description:
    'Kết quả kiểm tra số dư buổi sáng. Gửi balanceVnd khi máy tự đọc được, ' +
    'hoặc ussdText (chuỗi nhà mạng trả về) để server đọc, hoặc không gửi cả hai ' +
    'khi USSD lỗi. Server xoá số điện thoại trong chuỗi trước khi nhờ AI đọc.',
  properties: {
    checkedOn: {
      type: 'string',
      format: 'date',
      description: 'Ngày kiểm tra theo giờ Việt Nam (hôm nay ±1 ngày).',
    },
    deviceId: { type: 'string', format: 'uuid' },
    checkedAt: {
      type: 'string',
      format: 'date-time',
      description:
        'Thời điểm thực hiện kiểm tra, cùng ngày Việt Nam với checkedOn.',
    },
    simSlot: {
      type: 'integer',
      minimum: 0,
      maximum: 7,
      description: 'Chỉ số khe SIM bắt đầu từ 0.',
    },
    carrierName: { type: 'string', maxLength: 64 },
    ussdCode: { type: 'string', maxLength: 20, pattern: '^[*#0-9]{1,20}$' },
    balanceVnd: { type: 'integer', minimum: 0, maximum: 100000000 },
    ussdText: { type: 'string', minLength: 1, maxLength: 640 },
  },
};

export const simBalanceCheckSuccessSchema = successSchema({
  type: 'object',
  required: [
    'id',
    'checkedOn',
    'status',
    'balanceVnd',
    'source',
    'expiresAt',
    'thresholdVnd',
    'alerted',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    checkedOn: { type: 'string', format: 'date' },
    status: { type: 'string', enum: ['ok', 'low', 'failed'] },
    balanceVnd: { type: 'integer', nullable: true },
    source: { type: 'string', enum: ['regex', 'ai'], nullable: true },
    expiresAt: { type: 'string', format: 'date', nullable: true },
    thresholdVnd: { type: 'integer', example: 10000 },
    alerted: {
      type: 'boolean',
      description:
        'Đã báo người quản lý (số dư dưới ngưỡng, hoặc lỗi 2 buổi sáng liền).',
    },
  },
});
