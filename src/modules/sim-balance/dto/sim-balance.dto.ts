import { z } from 'zod';
import { VIETNAM_TIME_ZONE } from '../../../common/utils/age.util';
import {
  SIM_BALANCE_MAX_VND,
  USSD_TEXT_MAX_LENGTH,
} from '../sim-balance.constants';

const DAY_MS = 24 * 60 * 60 * 1000;
const vietnamDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: VIETNAM_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Today in Vietnam as a UTC-midnight date (what a DATE column stores). */
export function vietnamToday(now: Date = new Date()): Date {
  return new Date(`${vietnamDate.format(now)}T00:00:00.000Z`);
}

/**
 * The phone's morning check. It reads the balance by USSD and sends either
 * the amount its own patterns found, or the raw reply for the server to
 * read, or neither when USSD failed.
 */
export const reportSimBalanceSchema = z
  .object({
    checkedOn: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .transform((value) => new Date(`${value}T00:00:00.000Z`))
      .refine((value) => !Number.isNaN(value.getTime()), {
        message: 'checkedOn không hợp lệ',
      })
      .refine(
        (value) =>
          Math.abs(value.getTime() - vietnamToday().getTime()) <= DAY_MS,
        { message: 'checkedOn phải là hôm nay' },
      ),
    deviceId: z.string().uuid().optional(),
    checkedAt: z.iso
      .datetime({ offset: true })
      .transform((value) => new Date(value))
      .refine(
        (value) =>
          value.getTime() <= Date.now() + 5 * 60 * 1000 &&
          value.getTime() >= Date.now() - 2 * DAY_MS,
        { message: 'Thời điểm kiểm tra không hợp lệ' },
      )
      .optional(),
    simSlot: z.number().int().min(0).max(7).optional(),
    carrierName: z.string().trim().min(1).max(64).optional(),
    ussdCode: z
      .string()
      .regex(/^[*#0-9]{1,20}$/)
      .optional(),
    balanceVnd: z.number().int().min(0).max(SIM_BALANCE_MAX_VND).optional(),
    ussdText: z.string().trim().min(1).max(USSD_TEXT_MAX_LENGTH).optional(),
  })
  .strict()
  .refine(
    (value) =>
      !value.checkedAt ||
      vietnamToday(value.checkedAt).getTime() === value.checkedOn.getTime(),
    { message: 'checkedAt phải cùng ngày checkedOn theo giờ Việt Nam' },
  )
  .refine(
    (value) => value.balanceVnd === undefined || value.ussdText === undefined,
    { message: 'Chỉ gửi balanceVnd hoặc ussdText' },
  );

export type ReportSimBalanceDto = z.infer<typeof reportSimBalanceSchema>;
