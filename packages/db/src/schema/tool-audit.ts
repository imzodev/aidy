import { index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

/**
 * Audit trail of risky tool calls. Deliberately has no foreign keys: the
 * record must outlive the session or agent it describes.
 */
export const toolAuditLog = pgTable(
  'tool_audit_log',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    sessionId: text('session_id').notNull(),
    agentId: text('agent_id').notNull(),
    toolName: text('tool_name').notNull(),
    /** approval_requested | approval_granted | approval_denied | ran_with_approval | ran_unattended */
    event: text('event').notNull(),
    /** Redacted, truncated arguments. */
    args: text('args').notNull(),
  },
  (t) => ({
    createdAtIdx: index('tool_audit_log_created_at_idx').on(t.createdAt),
    sessionIdx: index('tool_audit_log_session_idx').on(
      t.sessionId,
      t.createdAt,
    ),
  }),
);

export type ToolAuditRow = typeof toolAuditLog.$inferSelect;
