import type { RunSpan } from '@aidyagent/shared-types';

export type SpanBar = {
  span: RunSpan;
  /** Percent of the run's width where the bar starts (0-100). */
  leftPct: number;
  /** Percent width, at least a sliver so very short steps stay visible. */
  widthPct: number;
};

const MIN_WIDTH_PCT = 0.8;

/**
 * Positions spans on a shared time axis from the first span's start to the
 * last span's end. A single instant (or no spans) yields full-width bars.
 */
export function layoutSpans(spans: RunSpan[]): SpanBar[] {
  if (spans.length === 0) return [];
  const starts = spans.map((s) => Date.parse(s.startedAt));
  const t0 = Math.min(...starts);
  const t1 = Math.max(...spans.map((s, i) => starts[i]! + s.durationMs));
  const total = Math.max(t1 - t0, 1);
  return spans.map((span, i) => {
    const widthPct = Math.max((span.durationMs / total) * 100, MIN_WIDTH_PCT);
    // A step at the very end is pulled back so its sliver stays on the track.
    const leftPct = Math.min(((starts[i]! - t0) / total) * 100, 100 - widthPct);
    return { span, leftPct, widthPct };
  });
}

/** 850 -> "850 ms", 1500 -> "1.5 s", 75000 -> "1m 15s". */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const m = Math.floor(ms / 60_000);
  return `${m}m ${Math.round((ms % 60_000) / 1000)}s`;
}
