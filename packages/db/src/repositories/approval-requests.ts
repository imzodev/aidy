import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  max,
  ne,
  or,
} from 'drizzle-orm';
import { nanoid } from 'nanoid';
import {
  APPROVAL_FIRST_CODE,
  type ApprovalRequest,
  type ApprovalRequestPayload,
  type ApprovalRequestStatus,
  type NewApprovalRequest,
  type RecordedApprovalAnswer,
} from '@aidyagent/shared-types';
import type { DatabaseClient } from '../client';
import * as schema from '../schema/approval-requests';

const t = schema.approvalRequests;

const toIso = (value: Date | string): string => new Date(value).toISOString();

function toRequest(row: schema.ApprovalRequestRow): ApprovalRequest {
  return {
    id: row.id,
    code: row.code,
    status: row.status as ApprovalRequestStatus,
    payload: JSON.parse(row.payload) as ApprovalRequestPayload,
    createdAt: toIso(row.createdAt),
    expiresAt: row.expiresAt === null ? null : toIso(row.expiresAt),
    askedAt: row.askedAt === null ? null : toIso(row.askedAt),
    note: row.note,
  };
}

/** Held calls and workflow steps waiting for the owner's answer. */
export class ApprovalRequestsRepository {
  private lastCode = APPROVAL_FIRST_CODE - 1;
  private creating: Promise<unknown> = Promise.resolve();

  constructor(private readonly db: DatabaseClient) {}

  /** Saves a request under the next free number. */
  create(input: NewApprovalRequest): Promise<ApprovalRequest> {
    // One at a time, so two requests can't pick the same number.
    const created = this.creating.then(() => this.insert(input));
    this.creating = created.catch(() => undefined);
    return created;
  }

  private async insert(input: NewApprovalRequest): Promise<ApprovalRequest> {
    const [top] = await this.db.select({ code: max(t.code) }).from(t);
    const code = Math.max(Number(top?.code ?? 0), this.lastCode) + 1;
    const [row] = await this.db
      .insert(t)
      .values({
        id: nanoid(),
        code,
        status: 'pending',
        sessionId:
          input.payload.kind === 'tool' ? input.payload.sessionId : null,
        payload: JSON.stringify(input.payload),
        createdAt: new Date(),
        expiresAt: input.expiresAt,
      })
      .returning();
    this.lastCode = code;
    return toRequest(row);
  }

  async find(id: string): Promise<ApprovalRequest | null> {
    const [row] = await this.db.select().from(t).where(eq(t.id, id)).limit(1);
    return row ? toRequest(row) : null;
  }

  async findByCode(code: number): Promise<ApprovalRequest | null> {
    const [row] = await this.db
      .select()
      .from(t)
      .where(eq(t.code, code))
      .limit(1);
    return row ? toRequest(row) : null;
  }

  /** Requests that can still be answered, oldest first. */
  async listPending(now: Date = new Date()): Promise<ApprovalRequest[]> {
    const rows = await this.db
      .select()
      .from(t)
      .where(
        and(
          eq(t.status, 'pending'),
          or(isNull(t.expiresAt), gt(t.expiresAt, now)),
        ),
      )
      .orderBy(asc(t.code));
    return rows.map(toRequest);
  }

  /** Notes that the question reached the owner. */
  async markAsked(id: string): Promise<void> {
    await this.db.update(t).set({ askedAt: new Date() }).where(eq(t.id, id));
  }

  /**
   * Records the answer, once: returns null if the request was already
   * answered, expired or cancelled.
   */
  async answer(
    id: string,
    status: 'approved' | 'rejected',
    input: RecordedApprovalAnswer,
    now: Date = new Date(),
  ): Promise<ApprovalRequest | null> {
    const [row] = await this.db
      .update(t)
      .set({
        status,
        answeredBy: input.answeredBy,
        note: input.note ?? null,
        answeredAt: now,
        ...(input.payload && { payload: JSON.stringify(input.payload) }),
      })
      .where(
        and(
          eq(t.id, id),
          eq(t.status, 'pending'),
          or(isNull(t.expiresAt), gt(t.expiresAt, now)),
        ),
      )
      .returning();
    return row ? toRequest(row) : null;
  }

  /** Marks the answer as being acted on, once. False if it already was. */
  async start(id: string): Promise<boolean> {
    const rows = await this.db
      .update(t)
      .set({ startedAt: new Date() })
      .where(and(eq(t.id, id), isNull(t.startedAt)))
      .returning();
    return rows.length > 0;
  }

  /** Answers nobody acted on yet, because the server stopped in between. */
  async listAnsweredNotStarted(): Promise<ApprovalRequest[]> {
    const rows = await this.db
      .select()
      .from(t)
      .where(
        and(
          inArray(t.status, ['approved', 'rejected']),
          isNull(t.startedAt),
          isNotNull(t.sessionId),
        ),
      )
      .orderBy(asc(t.code));
    return rows.map(toRequest);
  }

  async cancel(id: string): Promise<void> {
    await this.db
      .update(t)
      .set({ status: 'cancelled', answeredAt: new Date() })
      .where(and(eq(t.id, id), eq(t.status, 'pending')));
  }

  /** Closes requests whose time is up and returns them. */
  async expire(now: Date = new Date()): Promise<ApprovalRequest[]> {
    const rows = await this.db
      .update(t)
      .set({ status: 'expired', answeredAt: now })
      .where(and(eq(t.status, 'pending'), lte(t.expiresAt, now)))
      .returning();
    return rows.map(toRequest);
  }

  /** Deletes requests closed before `before`. Keeps the highest number. */
  async prune(before: Date): Promise<void> {
    const [top] = await this.db.select({ code: max(t.code) }).from(t);
    if (top?.code == null) return;
    await this.db
      .delete(t)
      .where(
        and(
          ne(t.status, 'pending'),
          lt(t.answeredAt, before),
          lt(t.code, Number(top.code)),
        ),
      );
  }
}

export function createApprovalRequestsRepository(
  db: DatabaseClient,
): ApprovalRequestsRepository {
  return new ApprovalRequestsRepository(db);
}
