import { z } from 'zod';

export const calendarDateSchema = z.iso
  .date({ message: 'Ngày sinh phải là ngày tồn tại, định dạng YYYY-MM-DD' })
  .refine((value) => !value.startsWith('0000-'), 'Năm sinh không hợp lệ');

export const birthDateSchema = calendarDateSchema.refine(
  (value) =>
    value <=
    new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(
      new Date(),
    ),
  'Ngày sinh không được ở tương lai',
);

export const genderSchema = z.enum(['male', 'female', 'other']);

export const uiModeSchema = z.enum(['kid', 'adult', 'assisted']);

export const registerUiModeSchema = z.enum(['adult', 'assisted']);

export const fullNameSchema = z.string().trim().min(2).max(100);

export const phoneNumberSchema = z
  .string()
  .trim()
  .regex(/^\+?[1-9]\d{7,14}$/, { message: 'Số điện thoại không hợp lệ' });

export const normalizedPhoneNumberSchema = phoneNumberSchema.transform(
  (value) => (value.startsWith('+') ? value : `+${value}`),
);
