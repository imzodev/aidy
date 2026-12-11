import { describe, expect, it } from 'vitest';
import { checkRunBudget, runBudgetNotice } from './run-budget.js';

describe('checkRunBudget', () => {
  it('is never exceeded without a budget', () => {
    expect(
      checkRunBudget(undefined, { totalTokens: 1e9, elapsedMs: 1e9 }),
    ).toBeUndefined();
    expect(
      checkRunBudget({}, { totalTokens: 1e9, elapsedMs: 1e9 }),
    ).toBeUndefined();
  });

  it('flags tokens once the limit is reached', () => {
    const b = { maxTokens: 1000 };
    expect(
      checkRunBudget(b, { totalTokens: 999, elapsedMs: 0 }),
    ).toBeUndefined();
    expect(checkRunBudget(b, { totalTokens: 1000, elapsedMs: 0 })).toEqual({
      kind: 'tokens',
      limit: 1000,
      used: 1000,
    });
  });

  it('flags wall time in whole seconds', () => {
    const b = { maxSeconds: 60 };
    expect(
      checkRunBudget(b, { totalTokens: 0, elapsedMs: 59_999 }),
    ).toBeUndefined();
    expect(checkRunBudget(b, { totalTokens: 0, elapsedMs: 61_500 })).toEqual({
      kind: 'time',
      limit: 60,
      used: 61,
    });
  });

  it('names the limit in the notice', () => {
    expect(runBudgetNotice({ kind: 'time', limit: 60, used: 61 })).toContain(
      '61 of 60 seconds',
    );
  });
});
