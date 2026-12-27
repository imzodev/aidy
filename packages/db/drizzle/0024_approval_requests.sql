-- ============================================================
-- Migration: 0024_approval_requests
-- Description: Tool calls and workflow steps waiting for the
--              owner's answer (on WhatsApp or in the web app).
--              Answered ones are deleted after a week: the payload
--              holds the call's arguments.
-- ============================================================

CREATE TABLE IF NOT EXISTS approval_requests (
  id text PRIMARY KEY NOT NULL,
  code integer NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending',
  session_id text REFERENCES sessions(id) ON DELETE CASCADE,
  payload text NOT NULL,
  asked_at timestamp with time zone,
  answered_by text,
  note text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  expires_at timestamp with time zone,
  answered_at timestamp with time zone,
  started_at timestamp with time zone
);

CREATE INDEX IF NOT EXISTS approval_requests_status_idx ON approval_requests(status);
