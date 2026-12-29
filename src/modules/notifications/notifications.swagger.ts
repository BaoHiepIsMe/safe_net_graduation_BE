import { successSchema } from '../../common/swagger/api-docs';
import { notificationDetailDoc } from './notification-detail';

export const notificationDataSchema = {
  type: 'object',
  required: [
    'id',
    'familyId',
    'type',
    'title',
    'message',
    'metadata',
    'isRead',
    'readAt',
    'createdAt',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    familyId: { type: 'string', format: 'uuid', nullable: true },
    type: {
      type: 'string',
      enum: [
        'geofence_enter',
        'geofence_exit',
        'sos_alert',
        'reminder',
        'message',
        'call_incoming',
        'location_signal_lost',
        'family_join_request',
        'family_join_request_processed',
        'family_role_changed',
        'care_recipient_left',
        'fall_detected',
        'sos_sms_failed',
        'sim_balance_low',
        'member_turning_18',
        'member_turned_18',
        'dob_change_requested',
        'dob_change_decided',
        'dob_changed',
        'family_invitation',
        'reminder_missed',
        'family_kin_link',
        'phone_time_limit',
        'phone_time_request',
        'phone_time_decided',
        'support_reply',
        'account_notice',
        'announcement',
        'device_changed',
        'camera_monitoring',
        'camera_lying',
      ],
    },
    title: {
      type: 'string',
      maxLength: 150,
      description:
        'Generated in the recipient’s language when created (vi by default, or en).',
    },
    message: {
      type: 'string',
      description:
        'The text used for delivery. Names and user-written content are preserved.',
    },
    metadata: {
      type: 'object',
      additionalProperties: false,
      required: [
        'geofenceId',
        'geofenceName',
        'memberId',
        'transition',
        'occurredAt',
        'sosEventId',
        'reminderId',
        'reminderLogId',
      ],
      properties: {
        detail: notificationDetailDoc,
        geofenceId: { type: 'string', format: 'uuid', nullable: true },
        requestId: { type: 'string', format: 'uuid' },
        invitationId: { type: 'string', format: 'uuid' },
        cameraId: { type: 'string', format: 'uuid' },
        linkId: { type: 'string', format: 'uuid' },
        decision: { type: 'string' },
        action: { type: 'string' },
        news: { type: 'string' },
        birthday: { type: 'string' },
        reason: { type: 'string' },
        lastLocationAt: { type: 'string', format: 'date-time' },
        lastSeenAt: { type: 'string', format: 'date-time' },
        latitude: { type: 'number' },
        longitude: { type: 'number' },
        geofenceName: { type: 'string', nullable: true },
        memberId: { type: 'string', format: 'uuid', nullable: true },
        transition: {
          type: 'string',
          enum: ['enter', 'exit'],
          nullable: true,
        },
        occurredAt: { type: 'string', format: 'date-time', nullable: true },
        sosEventId: { type: 'string', format: 'uuid', nullable: true },
        reminderId: { type: 'string', format: 'uuid', nullable: true },
        reminderLogId: { type: 'string', format: 'uuid', nullable: true },
        fallEventId: {
          type: 'string',
          format: 'uuid',
          description: 'Only on fall_detected.',
        },
        pressedAt: {
          type: 'string',
          format: 'date-time',
          nullable: true,
          description:
            'Only on sos_alert sent with pressedAt: when SOS was pressed (phone clock).',
        },
        dispatchId: {
          type: 'string',
          format: 'uuid',
          description: 'Only on sos_sms_failed.',
        },
        ticketRef: {
          type: 'string',
          description: 'Only on support_reply.',
        },
        link: {
          type: 'string',
          enum: ['help', 'support'],
          description: 'Only on announcement: the screen it leads to.',
        },
        balanceVnd: {
          type: 'integer',
          description: 'Only on sim_balance_low with status low.',
        },
        balanceStatus: {
          type: 'string',
          enum: ['low', 'failed'],
          description: 'Only on sim_balance_low.',
        },
      },
    },
    isRead: { type: 'boolean' },
    readAt: { type: 'string', format: 'date-time', nullable: true },
    createdAt: { type: 'string', format: 'date-time' },
  },
};

export const notificationSuccessSchema = successSchema(notificationDataSchema);
export const notificationListSuccessSchema = {
  type: 'object',
  required: ['success', 'data', 'pagination'],
  properties: {
    success: { type: 'boolean', example: true },
    data: { type: 'array', items: notificationDataSchema },
    pagination: {
      type: 'object',
      required: ['limit', 'nextCursor', 'hasMore'],
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        nextCursor: { type: 'string', nullable: true },
        hasMore: { type: 'boolean' },
      },
    },
  },
};
export const unreadCountSuccessSchema = successSchema({
  type: 'object',
  required: ['count'],
  properties: { count: { type: 'integer', minimum: 0 } },
});
export const readAllSuccessSchema = successSchema({
  type: 'object',
  required: ['updatedCount'],
  properties: { updatedCount: { type: 'integer', minimum: 0 } },
});
export const emptyMutationBodySchema = {
  type: 'object',
  additionalProperties: false,
  maxProperties: 0,
};

export const notificationReceivedSuccessSchema = successSchema({
  type: 'object',
  required: ['id', 'receivedAt'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    receivedAt: {
      type: 'string',
      format: 'date-time',
      description: 'Lần đầu máy người nhận báo đã nhận; gọi lại không đổi.',
    },
  },
});
