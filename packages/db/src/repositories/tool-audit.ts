import { and, desc, eq, lt } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import type {
  ToolAuditEntry,
  ToolAuditEvent,
  ToolAuditInput,
  ToolAuditQuery,
} from '@aidyagent/shared-types';
import type { DatabaseClient } from '../client';
import * as schema from '../schema/tool-audit';

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

function toEntry(row: schema.ToolAuditRow): ToolAuditEntry {
  return {
    id: row.id,
    createdAt: new Date(row.createdAt).toISOString(),
    sessionId: row.sessionId,
    agentId: row.agentId,
    toolName: row.toolName,
    event: row.event as ToolAuditEvent,
    args: row.args,
  };
}

/** Append-only record of risky tool calls (see `toolAuditLog`). */
export class ToolAuditRepository {
  constructor(private readonly db: DatabaseClient) {}

  async append(input: ToolAuditInput): Promise<void> {
    await this.db.insert(schema.toolAuditLog).values({
      id: nanoid(),
      createdAt: new Date(),
      ...input,
    });
  }

  /** Newest first. */
  async list(query: ToolAuditQuery = {}): Promise<ToolAuditEntry[]> {
    const limit = Math.min(
      Math.max(query.limit ?? DEFAULT_LIMIT, 1),
      MAX_LIMIT,
    );
    const t = schema.toolAuditLog;
    const conditions = [
      ...(query.before ? [lt(t.createdAt, new Date(query.before))] : []),
      ...(query.sessionId ? [eq(t.sessionId, query.sessionId)] : []),
      ...(query.agentId ? [eq(t.agentId, query.agentId)] : []),
      ...(query.event ? [eq(t.event, query.event)] : []),
    ];
    const rows = await this.db
      .select()
      .from(t)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(t.createdAt))
      .limit(limit);
    return rows.map(toEntry);
  }
}

export function createToolAuditRepository(
  db: DatabaseClient,
): ToolAuditRepository {
  return new ToolAuditRepository(db);
}
