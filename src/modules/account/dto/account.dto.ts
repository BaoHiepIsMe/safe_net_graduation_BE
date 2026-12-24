import { z } from 'zod';
import { normalizedPhoneNumberSchema } from '../../../common/schemas/profile.schema';
import { DELETION_REASONS } from '../account.constants';

const passwordSchema = z.string().min(1).max(128);
const emailSchema = z.string().trim().toLowerCase().email().max(150);
const codeSchema = z
  .string()
  .regex(/^\d{6}$/, { message: 'Mã xác thực gồm 6 chữ số' });

export const contactChangeSchema = z.discriminatedUnion('channel', [
  z
    .object({
      channel: z.literal('email'),
      value: emailSchema,
      password: passwordSchema,
    })
    .strict(),
  z
    .object({
      channel: z.literal('phone'),
      value: normalizedPhoneNumberSchema,
      password: passwordSchema,
    })
    .strict(),
]);

export const confirmContactChangeSchema = z.discriminatedUnion('channel', [
  z
    .object({
      channel: z.literal('email'),
      value: emailSchema,
      code: codeSchema,
      /** The code came to the current address, not the new one. */
      sentToCurrent: z.boolean().default(false),
    })
    .strict(),
  z
    .object({
      channel: z.literal('phone'),
      value: normalizedPhoneNumberSchema,
      code: codeSchema,
    })
    .strict(),
]);

export const accountDeletionSchema = z
  .object({
    password: passwordSchema,
    reason: z.enum(DELETION_REASONS).optional(),
  })
  .strict();

export type ContactChangeDto = z.infer<typeof contactChangeSchema>;
export type ConfirmContactChangeDto = z.infer<
  typeof confirmContactChangeSchema
>;
export type AccountDeletionDto = z.infer<typeof accountDeletionSchema>;
