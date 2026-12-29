import { pushState, stateOf } from './admin-health.service';

describe('health states', () => {
  it('says there is no data instead of guessing', () => {
    expect(stateOf()).toBe('no_data');
    expect(stateOf({ requests: 0, failed: 0 })).toBe('no_data');
    expect(pushState(false, { accepted: 0, failed: 0 })).toEqual({
      configured: false,
      state: 'no_data',
    });
    expect(pushState(true, { accepted: 0, failed: 0 }).state).toBe('no_data');
  });

  it('tells trouble from a single failure', () => {
    expect(stateOf({ requests: 2, failed: 1 })).toBe('ok');
    expect(stateOf({ requests: 1000, failed: 10 })).toBe('ok');
    expect(stateOf({ requests: 20, failed: 3 })).toBe('trouble');
    expect(pushState(true, { accepted: 1, failed: 9 }).state).toBe('trouble');
  });
});
