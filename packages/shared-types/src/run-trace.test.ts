import { describe, it, expect } from 'vitest';
import { summarizeRunSpans, type RunSpan } from './run-trace';

const span = (o: Partial<RunSpan>): RunSpan => ({
  id: 'x',
  runId: 'r',
  sessionId: 's',
  agentId: 'a',
  kind: 'tool',
  name: 't',
  startedAt: '2026-12-09T10:00:00.000Z',
  durationMs: 10,
  status: 'ok',
  ...o,
});

describe('summarizeRunSpans', () => {
  it('totals time, tokens and failures per kind', () => {
    const trace = summarizeRunSpans('r', [
      span({
        kind: 'llm',
        durationMs: 1000,
        promptTokens: 50,
        completionTokens: 5,
      }),
      span({
        kind: 'llm',
        durationMs: 500,
        promptTokens: 70,
        completionTokens: 9,
        status: 'error',
      }),
      span({ kind: 'tool', durationMs: 30 }),
      span({ kind: 'tool', durationMs: 20, status: 'error' }),
    ]);
    expect(trace.totals).toEqual({
      llmCalls: 2,
      toolCalls: 2,
      failures: 2,
      llmMs: 1500,
      toolMs: 50,
      promptTokens: 120,
      completionTokens: 14,
    });
  });
  it('is all zeros for a run with no spans', () => {
    expect(summarizeRunSpans('r', []).totals.llmCalls).toBe(0);
  });
});
