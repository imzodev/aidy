import { describe, it, expect } from 'vitest';
import type { RunSpan } from '@aidyagent/shared-types';
import { formatDuration, layoutSpans } from './run-trace-layout';

const span = (startedAt: string, durationMs: number): RunSpan => ({
  id: startedAt,
  runId: 'r',
  sessionId: 's',
  agentId: 'a',
  kind: 'tool',
  name: 't',
  startedAt,
  durationMs,
  status: 'ok',
});

describe('layoutSpans', () => {
  it('places bars along the run timeline', () => {
    const [a, b] = layoutSpans([
      span('2026-12-09T10:00:00.000Z', 1000),
      span('2026-12-09T10:00:03.000Z', 1000),
    ]);
    expect(a).toMatchObject({ leftPct: 0, widthPct: 25 });
    expect(b?.leftPct).toBe(75);
    expect(b?.widthPct).toBe(25);
  });

  it('keeps instant steps visible and inside the track', () => {
    const [, b] = layoutSpans([
      span('2026-12-09T10:00:00.000Z', 1000),
      span('2026-12-09T10:00:01.000Z', 0),
    ]);
    expect(b?.widthPct).toBeGreaterThan(0);
    expect((b?.leftPct ?? 0) + (b?.widthPct ?? 0)).toBeLessThanOrEqual(100);
  });

  it('handles no spans', () => {
    expect(layoutSpans([])).toEqual([]);
  });
});

describe('formatDuration', () => {
  it('uses ms, seconds, then minutes', () => {
    expect(formatDuration(850)).toBe('850 ms');
    expect(formatDuration(1500)).toBe('1.5 s');
    expect(formatDuration(75_000)).toBe('1m 15s');
  });
});
