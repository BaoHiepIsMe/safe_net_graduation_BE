import { RATING_HIGHLIGHTS } from '../../app-ratings/app-ratings.schemas';

/** Exact counts from the database; only [ratingStatistics] output leaves. */
export interface RatingTotals {
  stars: Record<string, number>;
  highlights: Record<string, number>;
  trend: { start: string; count: number; sum: number }[];
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
/** Whether showing [count] would describe between one and [min] - 1 people. */
const small = (count: number, min: number) => count > 0 && count < min;

/**
 * What may be shown of [totals] when no figure may describe fewer than [min]
 * people. A part that is too small hides its whole breakdown, since the total
 * would give it away; [all] guards against subtracting a period from it.
 */
export function ratingStatistics(
  totals: RatingTotals,
  min: number,
  all?: RatingTotals,
) {
  const counts = [5, 4, 3, 2, 1].map((stars) => ({
    stars,
    count: totals.stars[stars] ?? 0,
  }));
  const total = sum(counts.map((item) => item.count));
  const outside = all ? sum(Object.values(all.stars)) - total : 0;
  if (total === 0 && !small(outside, min)) return { state: 'empty' as const };
  if (small(total, min) || small(outside, min)) {
    return { state: 'withheld' as const };
  }
  const share = (count: number) => count / total;
  const distribution = counts.some((item) => small(item.count, min))
    ? null
    : counts.map((item) => ({ ...item, share: share(item.count) }));
  const tags = RATING_HIGHLIGHTS.map((highlight) => {
    const count = totals.highlights[highlight] ?? 0;
    return { highlight, count, share: share(count) };
  });
  return {
    state: 'shown' as const,
    total,
    average: sum(counts.map((item) => item.stars * item.count)) / total,
    distribution,
    lowShare: distribution && distribution[3].share + distribution[4].share,
    // The rest of the people did not pick the tag: that is a group as well.
    highlights: tags.some(
      ({ count }) => small(count, min) || small(total - count, min),
    )
      ? null
      : tags,
    trend: totals.trend.some((point) => small(point.count, min))
      ? null
      : totals.trend.map(({ start, count, sum: stars }) => ({
          start,
          count,
          average: stars / count,
        })),
  };
}
