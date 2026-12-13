import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CHECKPOINT_LIMITS } from '@aidyagent/shared-types';
import { createWorkspaceService } from '../workspace/service.js';
import { CheckpointService } from './service.js';

let base: string;
let ws: string;
let cp: CheckpointService;
const A = 'agent1';
const S = 'sess1';

const write = (p: string, text: string) => {
  mkdirSync(join(ws, p, '..'), { recursive: true });
  writeFileSync(join(ws, p), text);
};
const read = (p: string) => readFileSync(join(ws, p), 'utf8');

/** Runs a fake file-tool call the way the session service does. */
async function tool(
  run: string,
  name: string,
  path: string,
  change: () => void,
  extra: Record<string, unknown> = {},
) {
  const args = { path, ...extra };
  await cp.beforeTool(A, S, run, name, args);
  change();
  await cp.afterTool(A, S, run, name, args);
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'aidy-cp-'));
  const workspace = createWorkspaceService({ baseDir: join(base, 'ws') });
  ws = workspace.getWorkspacePath(A);
  mkdirSync(ws, { recursive: true });
  cp = new CheckpointService(join(base, 'checkpoints'), workspace);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('CheckpointService', () => {
  it("lists a reply's changes and undoes them", async () => {
    write('a.ts', 'one');
    write('gone.ts', 'keep me');
    await tool('r1', 'code_edit', 'a.ts', () => write('a.ts', 'two'));
    await tool('r1', 'code_edit', 'a.ts', () => write('a.ts', 'three'));
    await tool('r1', 'workspace_write', 'new/b.ts', () =>
      write('new/b.ts', 'b'),
    );
    await tool('r1', 'workspace_delete', 'gone.ts', () =>
      rmSync(join(ws, 'gone.ts')),
    );

    const [summary] = await cp.list(S);
    expect(summary?.files).toEqual([
      { path: 'a.ts', change: 'modified', restorable: true },
      { path: 'new/b.ts', change: 'created', restorable: true },
      { path: 'gone.ts', change: 'deleted', restorable: true },
    ]);

    const result = await cp.undo(S, 'r1');
    expect(result).toEqual({
      ok: true,
      restored: ['a.ts', 'new/b.ts', 'gone.ts'],
      skipped: [],
    });
    expect(read('a.ts')).toBe('one');
    expect(existsSync(join(ws, 'new/b.ts'))).toBe(false);
    expect(read('gone.ts')).toBe('keep me');
    expect((await cp.undo(S, 'r1')).ok).toBe(false);
    expect((await cp.list(S))[0]?.undoneAt).toBeDefined();
  });

  it('leaves out files a reply put back the way they were', async () => {
    write('a.ts', 'one');
    await tool('r1', 'code_edit', 'a.ts', () => write('a.ts', 'two'));
    await tool('r1', 'code_edit', 'a.ts', () => write('a.ts', 'one'));
    expect(await cp.list(S)).toEqual([]);
  });

  it('refuses to overwrite later changes unless forced', async () => {
    write('a.ts', 'one');
    await tool('r1', 'code_edit', 'a.ts', () => write('a.ts', 'two'));
    write('a.ts', 'edited by hand');
    const blocked = await cp.undo(S, 'r1');
    expect(blocked).toEqual({ ok: false, conflicts: ['a.ts'] });
    expect(read('a.ts')).toBe('edited by hand');
    expect((await cp.undo(S, 'r1', true)).ok).toBe(true);
    expect(read('a.ts')).toBe('one');
  });

  it('restores a deleted folder', async () => {
    write('dir/x.txt', 'x');
    write('dir/sub/y.txt', 'y');
    await tool(
      'r1',
      'workspace_delete',
      'dir',
      () => rmSync(join(ws, 'dir'), { recursive: true }),
      { recursive: true },
    );
    expect((await cp.list(S))[0]?.files.map((f) => f.path).sort()).toEqual([
      'dir/sub/y.txt',
      'dir/x.txt',
    ]);
    await cp.undo(S, 'r1');
    expect(read('dir/sub/y.txt')).toBe('y');
  });

  it('notes files too large to keep and skips them on undo', async () => {
    write('big.bin', 'x'.repeat(CHECKPOINT_LIMITS.maxFileBytes + 1));
    write('a.ts', 'one');
    await tool('r1', 'workspace_write', 'big.bin', () =>
      write('big.bin', 'small'),
    );
    await tool('r1', 'code_edit', 'a.ts', () => write('a.ts', 'two'));
    const files = (await cp.list(S))[0]?.files;
    expect(files?.[0]).toEqual({
      path: 'big.bin',
      change: 'modified',
      restorable: false,
    });
    const result = await cp.undo(S, 'r1');
    expect(result).toEqual({
      ok: true,
      restored: ['a.ts'],
      skipped: ['big.bin'],
    });
    expect(read('big.bin')).toBe('small');
  });

  it('ignores other tools, paths outside the workspace and bad ids', async () => {
    await cp.beforeTool(A, S, 'r1', 'exec_run', { path: 'a.ts' });
    await cp.beforeTool(A, S, 'r1', 'code_edit', { path: '../../escape.ts' });
    await cp.beforeTool(A, '../x', 'r1', 'code_edit', { path: 'a.ts' });
    expect(await cp.list(S)).toEqual([]);
    expect(await cp.undo('../x', 'r1')).toEqual({
      ok: false,
      error: 'Unknown checkpoint.',
    });
  });

  it('tells the agent once about undone files', async () => {
    write('a.ts', 'one');
    await tool('r1', 'code_edit', 'a.ts', () => write('a.ts', 'two'));
    expect(await cp.takeUndoNotice(S)).toBeUndefined();
    await cp.undo(S, 'r1');
    const note = await cp.takeUndoNotice(S);
    expect(note).toContain('[CHANGES_UNDONE]');
    expect(note).toContain('a.ts');
    expect(await cp.takeUndoNotice(S)).toBeUndefined();
  });

  it('keeps a bounded number of replies per chat and drops them with it', async () => {
    write('a.ts', '0');
    for (let i = 1; i <= CHECKPOINT_LIMITS.maxRunsPerSession + 2; i++) {
      await tool(`r${i}`, 'code_edit', 'a.ts', () => write('a.ts', String(i)));
      // Distinct timestamps keep the order stable.
      await new Promise((r) => setTimeout(r, 2));
    }
    const runs = await cp.list(S);
    expect(runs).toHaveLength(CHECKPOINT_LIMITS.maxRunsPerSession);
    expect(runs[0]?.runId).toBe('r3');
    await cp.deleteSession(S);
    expect(await cp.list(S)).toEqual([]);
  });
});
