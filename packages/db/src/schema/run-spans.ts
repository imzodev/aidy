import { index, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

/**
 * One row per model call or tool call inside a run. No foreign keys: spans
 * are written fire-and-forget and must never fail a run.
 */
export const runSpans = pgTable(
  'run_spans',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    sessionId: text('session_id').notNull(),
    agentId: text('agent_id').notNull(),
    /** llm | tool */
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    durationMs: integer('duration_ms').notNull(),
    /** ok | error */
    status: text('status').notNull(),
    error: text('error'),
    round: integer('round'),
    providerId: text('provider_id'),
    modelId: text('model_id'),
    promptTokens: integer('prompt_tokens'),
    completionTokens: integer('completion_tokens'),
  },
  (t) => ({
    runIdx: index('run_spans_run_idx').on(t.runId, t.startedAt),
    startedIdx: index('run_spans_started_idx').on(t.startedAt),
  }),
);

export type RunSpanRow = typeof runSpans.$inferSelect;
