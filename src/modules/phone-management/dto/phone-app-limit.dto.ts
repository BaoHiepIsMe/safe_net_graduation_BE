import { z } from 'zod';

const uuid = z.string().uuid();
const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** Android package names, as `phone-usage` reports them. */
export const appPackageSchema = z
  .string()
  .trim()
  .min(1)
  .max(150)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);

export const phoneAppLimitParamSchema = z
  .object({ familyId: uuid, memberId: uuid, appPackage: appPackageSchema })
  .strict();

export const upsertPhoneAppLimitSchema = z
  .object({
    appName: z.string().trim().min(1).max(100).nullable().optional(),
    dailyLimitMinutes: z.number().int().min(1).max(1440).nullable(),
    lockAfter: timeOfDay.nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.dailyLimitMinutes === null && value.lockAfter === null) {
      context.addIssue({
        code: 'custom',
        path: ['dailyLimitMinutes'],
        message: 'A daily limit or lock-after time is required',
      });
    }
  });

export type PhoneAppLimitParam = z.infer<typeof phoneAppLimitParamSchema>;
export type UpsertPhoneAppLimitDto = z.infer<typeof upsertPhoneAppLimitSchema>;
