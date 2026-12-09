/**
 * Trace of an agent run: one span per model call and per tool call, so a run
 * can be replayed and its time, tokens and failures attributed to a step.
 */
export const RUN_SPAN_KINDS = ['llm', 'tool'] as const;
export type RunSpanKind = (typeof RUN_SPAN_KINDS)[number];

export type RunSpanStatus = 'ok' | 'error';

export type RunSpan = {
  id: string;
  runId: string;
  sessionId: string;
  agentId: string;
  kind: RunSpanKind;
  /** Tool name, or the model id for an llm span. */
  name: string;
  /** ISO timestamp the step began. */
  startedAt: string;
  durationMs: number;
  status: RunSpanStatus;
  /** Provider error code or a short tool failure note (never tool output). */
  error?: string | undefined;
  /** Tool-loop round the step belongs to (1-based). */
  round?: number | undefined;
  /** llm spans only. */
  providerId?: string | undefined;
  modelId?: string | undefined;
  promptTokens?: number | undefined;
  completionTokens?: number | undefined;
};

export type RunSpanInput = Omit<RunSpan, 'id'>;

/** A run's spans plus the totals a reader wants first. */
export type RunTrace = {
  runId: string;
  spans: RunSpan[];
  totals: {
    llmCalls: number;
    toolCalls: number;
    failures: number;
    llmMs: number;
    toolMs: number;
    promptTokens: number;
    completionTokens: number;
  };
};

export function summarizeRunSpans(runId: string, spans: RunSpan[]): RunTrace {
  const totals = {
    llmCalls: 0,
    toolCalls: 0,
    failures: 0,
    llmMs: 0,
    toolMs: 0,
    promptTokens: 0,
    completionTokens: 0,
  };
  for (const s of spans) {
    if (s.status === 'error') totals.failures++;
    if (s.kind === 'llm') {
      totals.llmCalls++;
      totals.llmMs += s.durationMs;
      totals.promptTokens += s.promptTokens ?? 0;
      totals.completionTokens += s.completionTokens ?? 0;
    } else {
      totals.toolCalls++;
      totals.toolMs += s.durationMs;
    }
  }
  return { runId, spans, totals };
}
