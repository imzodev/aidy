import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseClient } from '../client';
import { RunSpansRepository } from './run-spans';

describe('RunSpansRepository (sqlite integration)', () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'run-spans-'));
  let dbConn: Awaited<ReturnType<typeof createDatabaseClient>>;
  let repo: RunSpansRepository;

  beforeAll(async () => {
    dbConn = await createDatabaseClient({
      kind: 'sqlite',
      sqlitePath: join(tmpDir, 'test.db'),
    });
    repo = new RunSpansRepository(dbConn.db);
  }, 30_000);

  afterAll(async () => {
    await dbConn.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  const base = { sessionId: 's', agentId: 'a', status: 'ok' as const };

  it('returns one run’s spans in start order, with llm details', async () => {
    await repo.append({
      ...base,
      runId: 'r1',
      kind: 'tool',
      name: 'code_read',
      startedAt: '2026-12-09T10:00:02.000Z',
      durationMs: 40,
      round: 1,
    });
    await repo.append({
      ...base,
      runId: 'r1',
      kind: 'llm',
      name: 'gpt-x',
      startedAt: '2026-12-09T10:00:00.000Z',
      durationMs: 1500,
      round: 1,
      providerId: 'openai',
      modelId: 'gpt-x',
      promptTokens: 100,
      completionTokens: 20,
    });
    await repo.append({
      ...base,
      runId: 'r2',
      kind: 'tool',
      name: 'exec_run',
      startedAt: '2026-12-09T10:00:01.000Z',
      durationMs: 5,
      status: 'error',
      error: 'denied',
    });

    const spans = await repo.listByRun('r1');
    expect(spans.map((s) => s.kind)).toEqual(['llm', 'tool']);
    expect(spans[0]).toMatchObject({
      providerId: 'openai',
      promptTokens: 100,
      durationMs: 1500,
    });
    expect(spans[1]?.providerId).toBeUndefined();
    expect((await repo.listByRun('r2'))[0]).toMatchObject({
      status: 'error',
      error: 'denied',
    });
  });

  it('prunes old spans', async () => {
    await repo.pruneBefore(new Date('2026-12-09T10:00:01.500Z'));
    expect((await repo.listByRun('r1')).map((s) => s.kind)).toEqual(['tool']);
    expect(await repo.listByRun('r2')).toHaveLength(0);
  });
});
