import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApprovalRequestPayload } from '@aidyagent/shared-types';
import { createDatabaseAdapter, type DatabaseAdapter } from '../adapter';

const HOUR = 60 * 60 * 1000;

describe('ApprovalRequestsRepository (sqlite integration)', () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'approval-requests-'));
  let db: DatabaseAdapter;
  let sessionId: string;

  const payload = (text = 'hi'): ApprovalRequestPayload => ({
    kind: 'tool',
    sessionId,
    agentId: 'a1',
    call: { name: 'gmail::send_message', arguments: { text } },
    scope: 'call',
    startedBy: { driver: 'customer_chat', sessionId, agentId: 'a1' },
    title: 'Use Gmail: send message',
    details: `> text: ${text}`,
  });
  const inOneHour = () => new Date(Date.now() + HOUR);

  beforeAll(async () => {
    db = await createDatabaseAdapter({
      kind: 'sqlite',
      sqlitePath: join(tmpDir, 'test.db'),
    });
    sessionId = (await db.repositories.sessions.create({ title: 'wa' })).id;
  }, 30_000);

  afterAll(async () => {
    await db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('numbers requests one after another, even when made at once', async () => {
    const repo = db.repositories.approvalRequests;
    const [a, b] = await Promise.all([
      repo.create({ payload: payload('a'), expiresAt: inOneHour() }),
      repo.create({ payload: payload('b'), expiresAt: inOneHour() }),
    ]);
    expect(a.code).toBeGreaterThanOrEqual(101);
    expect(b.code).toBe(a.code + 1);
    expect((await repo.findByCode(b.code))?.payload).toEqual(payload('b'));
    expect((await repo.listPending()).map((r) => r.id)).toEqual([a.id, b.id]);
    expect(b.askedAt).toBeNull();
    await repo.markAsked(b.id);
    expect((await repo.find(b.id))?.askedAt).not.toBeNull();
  });

  it('takes the first answer only', async () => {
    const repo = db.repositories.approvalRequests;
    const request = await repo.create({
      payload: payload(),
      expiresAt: inOneHour(),
    });
    const answers = await Promise.all([
      repo.answer(request.id, 'approved', { answeredBy: 'web' }),
      repo.answer(request.id, 'rejected', {
        answeredBy: 'owner',
        note: 'too expensive',
      }),
    ]);
    expect(answers.filter(Boolean)).toHaveLength(1);
    expect((await repo.listAnsweredNotStarted()).map((r) => r.id)).toEqual([
      request.id,
    ]);
    expect(await repo.start(request.id)).toBe(true);
    expect(await repo.start(request.id)).toBe(false);
    expect(await repo.listAnsweredNotStarted()).toEqual([]);
  });

  it('expires on time and then takes no answer', async () => {
    const repo = db.repositories.approvalRequests;
    const late = await repo.create({
      payload: payload(),
      expiresAt: new Date(Date.now() - 1),
    });
    expect((await repo.listPending()).some((r) => r.id === late.id)).toBe(
      false,
    );
    expect(
      await repo.answer(late.id, 'approved', { answeredBy: 'web' }),
    ).toBeNull();
    expect((await repo.expire()).map((r) => r.id)).toEqual([late.id]);
    expect((await repo.find(late.id))?.status).toBe('expired');
  });

  it('never reuses a number after old requests are deleted', async () => {
    const repo = db.repositories.approvalRequests;
    const last = await repo.create({
      payload: payload(),
      expiresAt: inOneHour(),
    });
    await repo.cancel(last.id);
    await repo.prune(new Date(Date.now() + HOUR));
    const next = await repo.create({
      payload: payload(),
      expiresAt: inOneHour(),
    });
    expect(next.code).toBe(last.code + 1);
  });

  it('keeps a workflow step waiting, with no session and no end', async () => {
    const repo = db.repositories.approvalRequests;
    const step = await repo.create({
      payload: {
        kind: 'workflow_step',
        taskId: 't1',
        taskTitle: 'Invoices',
        subtaskId: 's1',
        title: 'Check',
      },
      expiresAt: null,
    });
    const inAYear = new Date(Date.now() + 365 * 24 * HOUR);
    expect((await repo.listPending(inAYear)).map((r) => r.id)).toEqual([
      step.id,
    ]);
    await repo.expire(inAYear);
    expect((await repo.find(step.id))?.status).toBe('pending');
  });
});
