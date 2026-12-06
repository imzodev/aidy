import { describe, it, expect } from 'vitest';
import { parseFallbackModel } from './provider-retry';

describe('parseFallbackModel', () => {
  it('splits on the first slash only', () => {
    expect(parseFallbackModel('openai/gpt-4o-mini')).toEqual({
      providerId: 'openai',
      modelId: 'gpt-4o-mini',
    });
    expect(parseFallbackModel('openrouter/anthropic/claude-x')).toEqual({
      providerId: 'openrouter',
      modelId: 'anthropic/claude-x',
    });
  });
  it('rejects values without both halves', () => {
    for (const v of ['gpt', '/gpt', 'openai/', '']) {
      expect(parseFallbackModel(v)).toBeUndefined();
    }
  });
});
