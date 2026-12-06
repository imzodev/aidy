-- ============================================================
-- Migration: 0022_tool_audit_log
-- Description: Audit trail of risky tool calls (approvals asked,
--              granted, denied, and calls that ran unattended).
--              No foreign keys, so the record outlives sessions.
-- ============================================================

CREATE TABLE IF NOT EXISTS tool_audit_log (
  id text PRIMARY KEY NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  session_id text NOT NULL,
  agent_id text NOT NULL,
  tool_name text NOT NULL,
  event text NOT NULL,
  args text NOT NULL
);

CREATE INDEX IF NOT EXISTS tool_audit_log_created_at_idx ON tool_audit_log(created_at);
CREATE INDEX IF NOT EXISTS tool_audit_log_session_idx ON tool_audit_log(session_id, created_at);
