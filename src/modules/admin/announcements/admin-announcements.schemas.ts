import { z } from 'zod';
import {
  carriesLink,
  characters,
  cleanText,
} from '../../../common/text/sensitive-text';
import { pageQuery } from '../../../common/swagger/zod-body';

/** The only purposes there are; there is no way to choose who gets one. */
export const ANNOUNCEMENT_CATEGORIES = [
  'maintenance',
  'app_update',
  'security',
  'guide',
] as const;
/** Screens of the app an announcement may open. */
export const ANNOUNCEMENT_LINKS = ['help', 'support'] as const;
const FURTHEST_MS = 90 * 24 * 60 * 60_000;

const text = (min: number, max: number) =>
  z
    .string()
    .max(4 * max)
    .transform(cleanText)
    .refine((value) => characters(value) >= min, {
      message: `Hãy viết ít nhất ${min} ký tự`,
    })
    .refine((value) => characters(value) <= max, {
      message: `Nội dung dài tối đa ${max} ký tự`,
    })
    .refine((value) => !carriesLink(value), {
      message:
        'Không đặt đường dẫn hay địa chỉ email trong thông báo. Hãy chọn màn hình của ứng dụng',
    });
const title = text(5, 80).refine((value) => !value.includes('\n'), {
  message: 'Tiêu đề nằm trên một dòng',
});

export const announcementBody = z.strictObject({
  category: z.enum(ANNOUNCEMENT_CATEGORIES),
  titleVi: title,
  bodyVi: text(10, 600),
  titleEn: title,
  bodyEn: text(10, 600),
  link: z.enum(ANNOUNCEMENT_LINKS).nullable(),
  /** Null: as soon as it is approved. */
  sendAt: z.iso
    .datetime({ offset: true })
    .transform((value) => new Date(value))
    .refine(
      (value) =>
        value.getTime() > Date.now() &&
        value.getTime() < Date.now() + FURTHEST_MS,
      { message: 'Giờ gửi phải ở tương lai và trong vòng 90 ngày' },
    )
    .nullable(),
});
export type AnnouncementDto = z.infer<typeof announcementBody>;

const revision = z.number().int().min(1);
export const announcementEditBody = announcementBody.extend({ revision });
export type AnnouncementEditDto = z.infer<typeof announcementEditBody>;

export const announcementSubmitBody = z.strictObject({
  clientRequestId: z.uuid(),
  revision,
});
export type AnnouncementSubmitDto = z.infer<typeof announcementSubmitBody>;

export const announcementsQuery = z.strictObject({
  ...pageQuery,
  status: z
    .enum(['draft', 'scheduled', 'sending', 'sent', 'cancelled'])
    .optional(),
});
export type AnnouncementsQuery = z.infer<typeof announcementsQuery>;
