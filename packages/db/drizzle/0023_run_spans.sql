-- ============================================================
-- Migration: 0023_run_spans
-- Description: Trace of agent runs, one span per model call or
--              tool call. No foreign keys (best-effort writes).
-- ============================================================

CREATE TABLE IF NOT EXISTS run_spans (
  id text PRIMARY KEY NOT NULL,
  run_id text NOT NULL,
  session_id text NOT NULL,
  agent_id text NOT NULL,
  kind text NOT NULL,
  name text NOT NULL,
  started_at timestamp with time zone NOT NULL,
  duration_ms integer NOT NULL,
  status text NOT NULL,
  error text,
  round integer,
  provider_id text,
  model_id text,
  prompt_tokens integer,
  completion_tokens integer
);

CREATE INDEX IF NOT EXISTS run_spans_run_idx ON run_spans(run_id, started_at);
CREATE INDEX IF NOT EXISTS run_spans_started_idx ON run_spans(started_at);
