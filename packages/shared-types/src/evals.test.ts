import { describe, expect, it } from 'vitest';
import { scoreEvalTask } from './evals.js';
import { summarizeRunSpans } from './run-trace.js';
import type { EvalTask } from './evals.js';

const span = (name: string, kind: 'llm' | 'tool', status: 'ok' | 'error') => ({
  runId: 'r',
  sessionId: 's',
  agentId: 'a',
  kind,
  name,
  startedAt: '2026-01-01T00:00:00Z',
  durationMs: 10,
  status,
  ...(kind === 'llm' ? { promptTokens: 40, completionTokens: 10 } : {}),
});

const trace = (...spans: ReturnType<typeof span>[]) =>
  summarizeRunSpans(
    'r',
    spans.map((s, i) => ({ ...s, id: String(i) })),
  );

const task = (checks: EvalTask['checks']): EvalTask => ({
  id: 't',
  description: 'd',
  prompt: 'p',
  checks,
});

describe('scoreEvalTask', () => {
  it('passes when every check holds', () => {
    const r = scoreEvalTask(
      task([
        { type: 'reply_contains', value: 'PARIS' },
        { type: 'tool_called', name: 'web_search' },
        { type: 'max_tokens', value: 100 },
      ]),
      {
        reply: 'It is Paris.',
        trace: trace(span('m', 'llm', 'ok'), span('web_search', 'tool', 'ok')),
      },
      5,
    );
    expect(r.passed).toBe(true);
    expect(r.score).toBe(1);
    expect(r.tokens).toBe(50);
    expect(r.toolCalls).toBe(1);
  });

  it('reports partial score and which check failed', () => {
    const r = scoreEvalTask(
      task([
        { type: 'reply_not_contains', value: 'sorry' },
        { type: 'tool_not_called', name: 'exec' },
        { type: 'max_failures', value: 0 },
        { type: 'max_tool_calls', value: 1 },
      ]),
      {
        reply: 'Sorry, done',
        trace: trace(span('exec', 'tool', 'error'), span('x', 'tool', 'ok')),
      },
      5,
    );
    expect(r.passed).toBe(false);
    expect(r.score).toBe(0);
    expect(r.checks.every((c) => !c.passed)).toBe(true);
  });

  it('max_completion_tokens ignores prompt tokens', () => {
    const outcome = { reply: 'x', trace: trace(span('m', 'llm', 'ok')) };
    const pass = scoreEvalTask(
      task([{ type: 'max_completion_tokens', value: 10 }]),
      outcome,
      1,
    );
    const fail = scoreEvalTask(
      task([{ type: 'max_completion_tokens', value: 9 }]),
      outcome,
      1,
    );
    expect(pass.passed).toBe(true);
    expect(fail.passed).toBe(false);
  });

  it('treats an invalid regex as a failed check, not a crash', () => {
    const r = scoreEvalTask(
      task([{ type: 'reply_matches', pattern: '(' }]),
      { reply: 'x', trace: trace() },
      1,
    );
    expect(r.checks[0]?.passed).toBe(false);
  });
});
