/**
 * Audit trail of risky tool calls (shell, deletes, channel sends, browser
 * actions): who was asked, what they decided, and what ran without anyone to
 * ask.
 */
export const TOOL_AUDIT_EVENTS = [
  'approval_requested',
  'approval_granted',
  'approval_denied',
  'ran_with_approval',
  'ran_unattended',
  /** The agent is set to run risky tools without asking, in a chat. */
  'ran_auto_allowed',
  /** The agent is set to refuse risky tools in unattended runs. */
  'blocked',
] as const;

export type ToolAuditEvent = (typeof TOOL_AUDIT_EVENTS)[number];

export type ToolAuditEntry = {
  id: string;
  createdAt: string;
  sessionId: string;
  agentId: string;
  toolName: string;
  event: ToolAuditEvent;
  /** Arguments with secrets and typed text removed, truncated. */
  args: string;
};

export type ToolAuditInput = Omit<ToolAuditEntry, 'id' | 'createdAt'>;

export type ToolAuditQuery = {
  limit?: number;
  /** ISO timestamp; only entries older than this. */
  before?: string;
  sessionId?: string;
  agentId?: string;
  event?: ToolAuditEvent;
};
