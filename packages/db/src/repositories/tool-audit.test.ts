import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseClient } from '../client';
import { ToolAuditRepository } from './tool-audit';

describe('ToolAuditRepository (sqlite integration)', () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'tool-audit-'));
  let dbConn: Awaited<ReturnType<typeof createDatabaseClient>>;
  let repo: ToolAuditRepository;

  beforeAll(async () => {
    dbConn = await createDatabaseClient({
      kind: 'sqlite',
      sqlitePath: join(tmpDir, 'test.db'),
    });
    repo = new ToolAuditRepository(dbConn.db);
  }, 30_000);

  afterAll(async () => {
    await dbConn.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('appends entries and lists them newest first, filtered', async () => {
    await repo.append({
      sessionId: 's1',
      agentId: 'a1',
      toolName: 'exec_run',
      event: 'approval_requested',
      args: '{"command":"ls"}',
    });
    await new Promise((r) => setTimeout(r, 5));
    await repo.append({
      sessionId: 's1',
      agentId: 'a1',
      toolName: 'exec_run',
      event: 'approval_granted',
      args: '{"command":"ls"}',
    });
    await repo.append({
      sessionId: 's2',
      agentId: 'a2',
      toolName: 'workspace_delete',
      event: 'ran_unattended',
      args: '{}',
    });

    const all = await repo.list();
    expect(all).toHaveLength(3);
    const s1 = await repo.list({ sessionId: 's1' });
    expect(s1.map((e) => e.event)).toEqual([
      'approval_granted',
      'approval_requested',
    ]);
    expect(await repo.list({ event: 'ran_unattended' })).toHaveLength(1);
    expect(await repo.list({ agentId: 'a2' })).toHaveLength(1);
    expect(await repo.list({ limit: 1 })).toHaveLength(1);
    const oldest = s1[1]!;
    expect(await repo.list({ before: oldest.createdAt })).toHaveLength(0);
  }, 30_000);
});
