import { z } from 'zod';
import {
  birthDateSchema,
  fullNameSchema,
  genderSchema,
  normalizedPhoneNumberSchema,
  registerUiModeSchema,
} from '../../../common/schemas/profile.schema';

const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email({ message: 'Email không hợp lệ' })
  .max(254);

const passwordSchema = z
  .string()
  .min(8, { message: 'Mật khẩu phải có ít nhất 8 ký tự' })
  .max(128, { message: 'Mật khẩu không được vượt quá 128 ký tự' });

export const registerSchema = z
  .object({
    email: emailSchema.max(150),
    password: passwordSchema,
    phoneNumber: normalizedPhoneNumberSchema,
    fullName: fullNameSchema,
    gender: genderSchema,
    dateOfBirth: birthDateSchema,
    uiMode: registerUiModeSchema.optional(),
  })
  .strict();

export type RegisterDto = z.infer<typeof registerSchema>;

const loginPasswordSchema = z.string().min(1).max(128);

const loginDeviceSchema = z
  .object({
    /** Made by the app once per install, before anyone signs in. */
    installationId: z.string().uuid(),
    name: z.string().trim().min(1).max(100).optional(),
    platform: z.enum(['android', 'ios']),
  })
  .strict();

export type LoginDeviceDto = z.infer<typeof loginDeviceSchema>;

/** Absent from app versions that cannot ask for the e-mailed code. */
const loginOnDevice = {
  password: loginPasswordSchema,
  device: loginDeviceSchema.optional(),
  verification: z
    .object({
      challengeId: z.string().uuid(),
      code: z.string().regex(/^\d{6}$/, { message: 'Mã gồm 6 chữ số' }),
    })
    .strict()
    .optional(),
};

const verifiedOnItsDevice = (dto: {
  device?: unknown;
  verification?: unknown;
}) => !dto.verification || !!dto.device;

export const loginSchema = z.union([
  z
    .object({ email: emailSchema, ...loginOnDevice })
    .strict()
    .refine(verifiedOnItsDevice, { path: ['device'] }),
  z
    .object({ phoneNumber: normalizedPhoneNumberSchema, ...loginOnDevice })
    .strict()
    .refine(verifiedOnItsDevice, { path: ['device'] }),
]);

export type LoginDto = z.infer<typeof loginSchema>;

export const refreshTokenSchema = z
  .object({
    refreshToken: z.string().trim().min(1).max(4096),
  })
  .strict();

export type RefreshTokenDto = z.infer<typeof refreshTokenSchema>;

export const forgotPasswordSchema = z.object({ email: emailSchema }).strict();

export type ForgotPasswordDto = z.infer<typeof forgotPasswordSchema>;

export const resetPasswordSchema = z
  .object({ password: passwordSchema })
  .strict();

export type ResetPasswordDto = z.infer<typeof resetPasswordSchema>;

export const changePasswordSchema = z
  .object({
    currentPassword: loginPasswordSchema,
    newPassword: passwordSchema
      .regex(/[a-z]/, { message: 'Mật khẩu mới phải có chữ thường' })
      .regex(/[A-Z]/, { message: 'Mật khẩu mới phải có chữ hoa' })
      .regex(/\d/, { message: 'Mật khẩu mới phải có chữ số' })
      .regex(/[^A-Za-z0-9]/, {
        message: 'Mật khẩu mới phải có ký tự đặc biệt',
      }),
  })
  .strict();

export type ChangePasswordDto = z.infer<typeof changePasswordSchema>;
