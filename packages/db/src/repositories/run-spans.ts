import { asc, eq, lt } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import type {
  RunSpan,
  RunSpanInput,
  RunSpanKind,
  RunSpanStatus,
} from '@aidyagent/shared-types';
import type { DatabaseClient } from '../client';
import * as schema from '../schema/run-spans';

const MAX_SPANS_PER_RUN = 2000;

function toSpan(row: schema.RunSpanRow): RunSpan {
  return {
    id: row.id,
    runId: row.runId,
    sessionId: row.sessionId,
    agentId: row.agentId,
    kind: row.kind as RunSpanKind,
    name: row.name,
    startedAt: new Date(row.startedAt).toISOString(),
    durationMs: row.durationMs,
    status: row.status as RunSpanStatus,
    error: row.error ?? undefined,
    round: row.round ?? undefined,
    providerId: row.providerId ?? undefined,
    modelId: row.modelId ?? undefined,
    promptTokens: row.promptTokens ?? undefined,
    completionTokens: row.completionTokens ?? undefined,
  };
}

/** Trace spans of agent runs (see `runSpans`). */
export class RunSpansRepository {
  constructor(private readonly db: DatabaseClient) {}

  async append(input: RunSpanInput): Promise<void> {
    await this.db.insert(schema.runSpans).values({
      id: nanoid(),
      ...input,
      startedAt: new Date(input.startedAt),
      error: input.error ?? null,
      round: input.round ?? null,
      providerId: input.providerId ?? null,
      modelId: input.modelId ?? null,
      promptTokens: input.promptTokens ?? null,
      completionTokens: input.completionTokens ?? null,
    });
  }

  /** A run's spans in the order they began. */
  async listByRun(runId: string): Promise<RunSpan[]> {
    const t = schema.runSpans;
    const rows = await this.db
      .select()
      .from(t)
      .where(eq(t.runId, runId))
      .orderBy(asc(t.startedAt))
      .limit(MAX_SPANS_PER_RUN);
    return rows.map(toSpan);
  }

  /** Deletes spans older than `before`; returns nothing (best effort). */
  async pruneBefore(before: Date): Promise<void> {
    await this.db
      .delete(schema.runSpans)
      .where(lt(schema.runSpans.startedAt, before));
  }
}

export function createRunSpansRepository(
  db: DatabaseClient,
): RunSpansRepository {
  return new RunSpansRepository(db);
}
