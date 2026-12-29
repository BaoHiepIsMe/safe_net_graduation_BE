import { ratingStatistics, type RatingTotals } from './rating-statistics';

const totals = (
  stars: Record<number, number>,
  extra: Partial<RatingTotals> = {},
): RatingTotals => ({ stars, highlights: {}, trend: [], ...extra });

const even = totals({ 1: 2, 2: 2, 3: 2, 4: 2, 5: 2 });

describe('ratingStatistics', () => {
  it('has no score without ratings, instead of 0 out of 5', () => {
    expect(ratingStatistics(totals({}), 1)).toEqual({ state: 'empty' });
    expect(ratingStatistics(totals({}), 10)).toEqual({ state: 'empty' });
  });

  it('gives 10 ratings, 3.0 and 40% low for two of each star', () => {
    expect(ratingStatistics(even, 1)).toMatchObject({
      state: 'shown',
      total: 10,
      average: 3,
      lowShare: 0.4,
      distribution: [5, 4, 3, 2, 1].map((stars) => ({
        stars,
        count: 2,
        share: 0.2,
      })),
    });
  });

  it.each([
    [1, 'withheld'],
    [9, 'withheld'],
    [10, 'shown'],
    [11, 'shown'],
  ])('with a threshold of 10, %i ratings are %s', (count, state) => {
    expect(ratingStatistics(totals({ 5: count }), 10).state).toBe(state);
  });

  it('hides a whole breakdown when one part of it is small', () => {
    const result = ratingStatistics(
      totals(
        { 5: 20, 1: 3 },
        {
          highlights: { easyToUse: 12, fastAlerts: 2 },
          trend: [
            { start: '2026-12-14', count: 20, sum: 100 },
            { start: '2026-12-21', count: 3, sum: 3 },
          ],
        },
      ),
      10,
    );
    expect(result).toMatchObject({
      state: 'shown',
      total: 23,
      distribution: null,
      lowShare: null,
      highlights: null,
      trend: null,
    });
  });

  it('withholds a period that leaves only a few people outside it', () => {
    const all = totals({ 5: 30 });
    expect(ratingStatistics(totals({ 5: 25 }), 10, all).state).toBe('withheld');
    expect(ratingStatistics(totals({ 5: 20 }), 10, all).state).toBe('shown');
    expect(ratingStatistics(totals({ 5: 30 }), 10, all).state).toBe('shown');
  });

  it('counts a tag against the people, not the picks', () => {
    const result = ratingStatistics(
      totals({ 4: 4 }, { highlights: { easyToUse: 4, accurateMap: 3 } }),
      1,
    );
    expect(result).toMatchObject({
      highlights: [
        { highlight: 'easyToUse', share: 1 },
        { highlight: 'accurateMap', share: 0.75 },
        { highlight: 'fastAlerts', count: 0 },
        { highlight: 'handyReminders', count: 0 },
      ],
    });
  });
});
