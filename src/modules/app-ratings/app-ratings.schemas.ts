import { z } from 'zod';
import { characters, cleanText } from '../../common/text/sensitive-text';

/** The points a user may praise; the app names them the same way. */
export const RATING_HIGHLIGHTS = [
  'easyToUse',
  'accurateMap',
  'fastAlerts',
  'handyReminders',
] as const;
export const RATING_COMMENT_MAX = 1000;

export const saveRatingSchema = z.strictObject({
  stars: z.int().min(1).max(5),
  highlights: z
    .array(z.enum(RATING_HIGHLIGHTS))
    .max(20)
    .default([])
    .transform((tags) => [...new Set(tags)].sort()),
  comment: z
    .string()
    .max(8 * RATING_COMMENT_MAX)
    .default('')
    .transform(cleanText)
    .refine((text) => characters(text) <= RATING_COMMENT_MAX, {
      message: `Nhận xét dài tối đa ${RATING_COMMENT_MAX} ký tự`,
    }),
  /** The revision this edit is based on; null or absent for a first rating. */
  revision: z.uuid().nullish(),
});
export type SaveRatingDto = z.infer<typeof saveRatingSchema>;
