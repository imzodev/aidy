import { index, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { sessions } from './sessions';

/** Tool calls and workflow steps waiting for the owner's answer. */
export const approvalRequests = pgTable(
  'approval_requests',
  {
    id: text('id').primaryKey(),
    /** The number the owner answers with. */
    code: integer('code').notNull().unique(),
    /** pending | approved | rejected | expired | cancelled */
    status: text('status').notNull().default('pending'),
    /** The session the call was held in. Null for a workflow step. */
    sessionId: text('session_id').references(() => sessions.id, {
      onDelete: 'cascade',
    }),
    /** JSON of ApprovalRequestPayload. */
    payload: text('payload').notNull(),
    /** When the owner got the question by message. */
    askedAt: timestamp('asked_at', { withTimezone: true }),
    answeredBy: text('answered_by'),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** Null waits until answered. */
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    answeredAt: timestamp('answered_at', { withTimezone: true }),
    /** When the run that acts on the answer began. */
    startedAt: timestamp('started_at', { withTimezone: true }),
  },
  (t) => ({
    statusIdx: index('approval_requests_status_idx').on(t.status),
  }),
);

export type ApprovalRequestRow = typeof approvalRequests.$inferSelect;
