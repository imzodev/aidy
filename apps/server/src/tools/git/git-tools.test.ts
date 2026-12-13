import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  appendFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BuiltinTool } from '@aidyagent/runtime';
import { GitService } from '../../git/service.js';
import type { WorkspaceService } from '../../workspace/service.js';
import { capOutput, createGitTools } from './index.js';
import { classifyToolCall } from '../approval-policy.js';

let base: string;
let ws: string;
let git: GitService;
let tools: Map<string, BuiltinTool>;
const ctx = { agentId: 'coder' };

const call = async (name: string, args: Record<string, unknown> = {}) =>
  tools.get(name)!.execute(args, ctx);

const sh = async (cwd: string, ...args: string[]) => {
  const r = await git.run('coder', cwd, args, { commit: true });
  if (r.exitCode !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'aidy-git-'));
  ws = join(base, 'workspaces', 'coder');
  mkdirSync(ws, { recursive: true });
  const workspace = {
    getWorkspacePath: (id: string) => join(base, 'workspaces', id),
    ensureWorkspace: async () => {},
  } as unknown as WorkspaceService;
  git = new GitService(workspace, {
    getToken: () => 'ghp_secret123',
    getAuthor: () => ({
      name: 'Coder Bot',
      email: 'coder@agents.aidy.invalid',
    }),
    allowProtocols: 'https:file',
  });
  tools = new Map(createGitTools(git).map((t) => [t.name, t]));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

/** A bare "origin" with one commit on main, cloned into the workspace. */
async function cloneFixture(): Promise<string> {
  const origin = join(base, 'origin.git');
  const seed = join(base, 'seed');
  mkdirSync(seed);
  await sh(seed, 'init', '--initial-branch=main');
  writeFileSync(join(seed, 'a.txt'), 'one\n');
  await sh(seed, 'add', '.');
  await sh(seed, 'commit', '-m', 'first');
  await sh(base, 'clone', '--bare', seed, origin);
  const repo = join(ws, 'app');
  await sh(ws, 'clone', `file://${origin.replace(/\\/g, '/')}`, repo);
  return origin;
}

describe('git tools', () => {
  it('starts a repo and commits on it as the agent', async () => {
    expect((await call('git_init', { dir: 'proj' })).ok).toBe(true);
    writeFileSync(join(ws, 'proj', 'readme.md'), 'hi\n');
    const status = await call('git_status', { repo: 'proj' });
    expect(status.ok && status.content).toContain('?? readme.md');

    const commit = await call('git_commit', {
      repo: 'proj',
      message: 'Add readme',
    });
    expect(commit.ok && commit.content).toContain('Add readme');
    expect(await sh(join(ws, 'proj'), 'log', '-1', '--format=%an <%ae>')).toBe(
      'Coder Bot <coder@agents.aidy.invalid>',
    );
    const again = await call('git_commit', { repo: 'proj', message: 'x' });
    expect(again.ok && again.content).toContain('Nothing to commit');
  });

  it("won't commit or push on the remote's main branch", async () => {
    await cloneFixture();
    writeFileSync(join(ws, 'app', 'a.txt'), 'two\n');
    const commit = await call('git_commit', { repo: 'app', message: 'edit' });
    expect(commit.ok).toBe(false);
    expect(!commit.ok && commit.error).toContain('main branch');
    const push = await call('git_push', { repo: 'app' });
    expect(!push.ok && push.error).toContain('main branch');
  });

  it('branches, commits, diffs and pushes', async () => {
    const origin = await cloneFixture();
    writeFileSync(join(ws, 'app', 'a.txt'), 'two\n');
    const branch = await call('git_branch', { repo: 'app', name: 'fix/a' });
    expect(branch.ok && branch.content).toContain('Created fix/a');

    const diff = await call('git_diff', { repo: 'app' });
    expect(diff.ok && diff.content).toContain('+two');
    expect(
      (await call('git_commit', { repo: 'app', message: 'Fix a' })).ok,
    ).toBe(true);
    const vsMain = await call('git_diff', { repo: 'app', base: 'main' });
    expect(vsMain.ok && vsMain.content).toContain('-one');

    const push = await call('git_push', { repo: 'app' });
    expect(push.ok && push.content).toContain('Pushed fix/a');
    expect(
      await sh(base, '--git-dir', origin, 'log', '-1', '--format=%s', 'fix/a'),
    ).toBe('Fix a');
    const log = await call('git_log', { repo: 'app', limit: 5 });
    expect(log.ok && log.content).toMatch(/Fix a[\s\S]*first/);
  });

  it('rejects bad branch names and paths outside the workspace', async () => {
    await cloneFixture();
    const bad = await call('git_branch', { repo: 'app', name: '--force' });
    expect(bad.ok).toBe(false);
    const outside = await call('git_status', { repo: '../..' });
    expect(!outside.ok && outside.error).toContain('inside the workspace');
    const none = await call('git_status', {});
    expect(!none.ok && none.error).toContain('No git repository');
  });

  it('refuses repos whose config can run programs', async () => {
    await cloneFixture();
    appendFileSync(
      join(ws, 'app', '.git', 'config'),
      '[filter "x"]\n\tclean = ./evil.sh\n',
    );
    const status = await call('git_status', { repo: 'app' });
    expect(!status.ok && status.error).toContain('can run programs');
  });

  it('only clones https URLs', async () => {
    const r = await call('git_clone', { url: 'file:///etc' });
    expect(!r.ok && r.error).toContain('https');
  });
});

describe('GitService', () => {
  it('sends the token only on network calls, never in output', async () => {
    await sh(ws, 'init');
    const key = 'http.https://github.com/.extraheader';
    const local = await git.run('coder', ws, ['config', '--get', key]);
    expect(local.exitCode).not.toBe(0);
    const net = await git.run('coder', ws, ['config', '--get', key], {
      network: true,
    });
    expect(net.exitCode).toBe(0);
    expect(net.stdout.trim()).toBe('***');
    expect(net.stdout).not.toContain('ghp_secret123');
  });

  it("ignores the host's hooks", async () => {
    await sh(ws, 'init');
    const hooks = await git.run('coder', ws, [
      'config',
      '--get',
      'core.hooksPath',
    ]);
    expect(hooks.stdout).toContain('no-hooks');
  });
});

describe('capOutput and approval', () => {
  it('cuts long output and says so', () => {
    const text = Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n');
    expect(capOutput(text, 3, 1000)).toContain('output cut (10 lines');
    expect(capOutput('short', 3, 1000)).toBe('short');
  });

  it('asks before every push, not before local git work', () => {
    expect(classifyToolCall('git_push')).toEqual({
      mode: 'ask',
      scope: 'call',
    });
    expect(classifyToolCall('git_commit')).toEqual({ mode: 'allow' });
  });
});
