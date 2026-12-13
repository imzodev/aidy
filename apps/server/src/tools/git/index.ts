import { existsSync } from 'node:fs';
import { basename, relative } from 'node:path';
import type { BuiltinTool, BuiltinToolContext } from '@aidyagent/runtime';
import {
  GITHUB_TOKEN_SECRET,
  GIT_OUTPUT_LIMITS,
  type GitRunResult,
} from '@aidyagent/shared-types';
import type { GitService } from '../../git/service.js';
import {
  gitBranchMeta,
  gitCloneMeta,
  gitCommitMeta,
  gitDiffMeta,
  gitInitMeta,
  gitLogMeta,
  gitPushMeta,
  gitStatusMeta,
} from '../catalog.js';

type ToolResult = Awaited<ReturnType<BuiltinTool['execute']>>;

const REPO_PARAM = {
  type: 'string',
  description:
    'Folder of the repository, relative to the workspace. Default: the workspace itself.',
} as const;

const str = (args: Record<string, unknown>, key: string): string | undefined =>
  typeof args[key] === 'string' && (args[key] as string).trim()
    ? (args[key] as string).trim()
    : undefined;

const failed = (what: string, r: GitRunResult): ToolResult => ({
  ok: false,
  error: r.timedOut
    ? `${what} timed out.`
    : `${what} failed: ${(r.stderr || r.stdout).trim() || `exit code ${r.exitCode}`}`,
});

/** Cuts long output to the first lines/chars, saying so. */
export function capOutput(
  text: string,
  maxLines: number,
  maxChars: number,
): string {
  const lines = text.split('\n');
  let out = lines.slice(0, maxLines).join('\n');
  if (out.length > maxChars) out = out.slice(0, maxChars);
  return out.length < text.length
    ? `${out}\n… output cut (${lines.length} lines in all). Narrow it with path.`
    : out;
}

/** Branch names git accepts and that can't be read as an option. */
async function validBranch(
  git: GitService,
  ctx: BuiltinToolContext,
  repo: string,
  name: string,
): Promise<boolean> {
  if (name.startsWith('-')) return false;
  const r = await git.run(ctx.agentId, repo, [
    'check-ref-format',
    '--branch',
    name,
  ]);
  return r.exitCode === 0;
}

type Repo = { ok: true; repo: string } | { ok: false; error: string };

async function openRepo(
  git: GitService,
  ctx: BuiltinToolContext,
  args: Record<string, unknown>,
): Promise<Repo> {
  const dir = git.resolvePath(ctx.agentId, str(args, 'repo'));
  if (!dir) return { ok: false, error: 'repo must be inside the workspace.' };
  const repo = await git.repoRoot(ctx.agentId, dir);
  if (!repo) {
    return {
      ok: false,
      error: `No git repository at ${str(args, 'repo') ?? 'the workspace root'}. Clone one with git_clone or start one with git_init.`,
    };
  }
  const unsafe = git.unsafeConfig(repo);
  return unsafe ? { ok: false, error: unsafe } : { ok: true, repo };
}

/** Refuses work on the branch the remote treats as main. */
async function guardBranch(
  git: GitService,
  ctx: BuiltinToolContext,
  repo: string,
  action: string,
  requireRemote: boolean,
): Promise<{ branch: string } | { error: string }> {
  const branch = await git.currentBranch(ctx.agentId, repo);
  if (!branch) {
    return {
      error: `Not on a branch (detached HEAD). Create one with git_branch before you ${action}.`,
    };
  }
  const main = await git.defaultBranch(ctx.agentId, repo);
  const protectedNames = requireRemote
    ? new Set([main, 'main', 'master'])
    : new Set([main]);
  if (protectedNames.has(branch)) {
    return {
      error: `You're on ${branch}, the repository's main branch, and agents don't ${action} there. Create a branch with git_branch first; your changes come with you.`,
    };
  }
  return { branch };
}

function cloneTool(git: GitService): BuiltinTool {
  return {
    name: gitCloneMeta.name,
    description: gitCloneMeta.description,
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description:
            'https URL of the repository, e.g. https://github.com/owner/repo',
        },
        dir: {
          type: 'string',
          description:
            'Folder to clone into, relative to the workspace. Default: the repository name.',
        },
      },
      required: ['url'],
    },
    async execute(args, ctx) {
      const url = str(args, 'url');
      if (!url || !/^https:\/\/[^\s]+$/i.test(url)) {
        return { ok: false, error: 'url must be an https URL.' };
      }
      const name =
        str(args, 'dir') ??
        basename(url.replace(/\/+$/, '')).replace(/\.git$/i, '');
      const target = git.resolvePath(ctx.agentId, name);
      if (!target || target === git.workspaceRoot(ctx.agentId)) {
        return {
          ok: false,
          error: 'dir must be a folder inside the workspace.',
        };
      }
      if (existsSync(target)) {
        return {
          ok: false,
          error: `${name} already exists in the workspace. Use it, or pass another dir.`,
        };
      }
      await git.ensureWorkspace(ctx.agentId);
      const r = await git.run(
        ctx.agentId,
        git.workspaceRoot(ctx.agentId),
        ['clone', '--no-recurse-submodules', '--', url, target],
        { network: true, ...(ctx.signal ? { signal: ctx.signal } : {}) },
      );
      if (r.exitCode !== 0) return failed('Clone', r);
      const branch = await git.currentBranch(ctx.agentId, target);
      return {
        ok: true,
        content: `Cloned into ${relative(git.workspaceRoot(ctx.agentId), target)}${branch ? ` (on ${branch})` : ''}. Create a branch with git_branch before you commit.`,
      };
    },
  };
}

function initTool(git: GitService): BuiltinTool {
  return {
    name: gitInitMeta.name,
    description: gitInitMeta.description,
    parameters: {
      type: 'object',
      properties: {
        dir: {
          type: 'string',
          description:
            'Folder for the new repository, relative to the workspace.',
        },
      },
      required: ['dir'],
    },
    async execute(args, ctx) {
      const target = git.resolvePath(ctx.agentId, str(args, 'dir'));
      if (!target || target === git.workspaceRoot(ctx.agentId)) {
        return {
          ok: false,
          error: 'dir must be a folder inside the workspace.',
        };
      }
      await git.ensureWorkspace(ctx.agentId);
      const r = await git.run(ctx.agentId, git.workspaceRoot(ctx.agentId), [
        'init',
        '--initial-branch=main',
        '--',
        target,
      ]);
      if (r.exitCode !== 0) return failed('git init', r);
      return {
        ok: true,
        content: `Started a git repository in ${relative(git.workspaceRoot(ctx.agentId), target)} on branch main.`,
      };
    },
  };
}

function statusTool(git: GitService): BuiltinTool {
  return {
    name: gitStatusMeta.name,
    description: gitStatusMeta.description,
    parameters: { type: 'object', properties: { repo: REPO_PARAM } },
    async execute(args, ctx) {
      const open = await openRepo(git, ctx, args);
      if (!open.ok) return open;
      const r = await git.run(ctx.agentId, open.repo, [
        'status',
        '--short',
        '--branch',
        '--untracked-files=all',
      ]);
      if (r.exitCode !== 0) return failed('git status', r);
      const main = await git.defaultBranch(ctx.agentId, open.repo);
      const lines = r.stdout.trimEnd().split('\n');
      const changes = lines.length - 1;
      return {
        ok: true,
        content: [
          capOutput(lines.join('\n'), 200, 12_000),
          changes === 0 ? 'Working tree clean.' : `${changes} changed file(s).`,
          ...(main ? [`Main branch: ${main}.`] : []),
        ].join('\n'),
      };
    },
  };
}

function diffTool(git: GitService): BuiltinTool {
  return {
    name: gitDiffMeta.name,
    description: gitDiffMeta.description,
    parameters: {
      type: 'object',
      properties: {
        repo: REPO_PARAM,
        path: {
          type: 'string',
          description: 'Only this file or folder, relative to the repository.',
        },
        staged: {
          type: 'boolean',
          description: 'Show staged changes instead of unstaged ones.',
        },
        base: {
          type: 'string',
          description:
            'Compare the working tree with this branch or commit instead, e.g. main.',
        },
      },
    },
    async execute(args, ctx) {
      const open = await openRepo(git, ctx, args);
      if (!open.ok) return open;
      const base = str(args, 'base');
      if (base && base.startsWith('-')) {
        return { ok: false, error: 'base must be a branch or commit.' };
      }
      const range = [
        ...(args['staged'] === true ? ['--staged'] : []),
        ...(base ? [base] : []),
      ];
      const path = str(args, 'path');
      const scope = path ? ['--', path] : [];
      const opts = ['--no-ext-diff', '--no-textconv', '--no-color'];
      const stat = await git.run(ctx.agentId, open.repo, [
        'diff',
        ...opts,
        '--stat',
        ...range,
        ...scope,
      ]);
      if (stat.exitCode !== 0) return failed('git diff', stat);
      if (!stat.stdout.trim()) {
        return { ok: true, content: 'No differences.' };
      }
      const patch = await git.run(ctx.agentId, open.repo, [
        'diff',
        ...opts,
        ...range,
        ...scope,
      ]);
      if (patch.exitCode !== 0) return failed('git diff', patch);
      return {
        ok: true,
        content: `${stat.stdout.trimEnd()}\n\n${capOutput(
          patch.stdout.trimEnd(),
          GIT_OUTPUT_LIMITS.diffLines,
          GIT_OUTPUT_LIMITS.diffChars,
        )}`,
      };
    },
  };
}

function logTool(git: GitService): BuiltinTool {
  return {
    name: gitLogMeta.name,
    description: gitLogMeta.description,
    parameters: {
      type: 'object',
      properties: {
        repo: REPO_PARAM,
        limit: {
          type: 'number',
          description: `How many commits, newest first (default 10, max ${GIT_OUTPUT_LIMITS.logEntries}).`,
        },
      },
    },
    async execute(args, ctx) {
      const open = await openRepo(git, ctx, args);
      if (!open.ok) return open;
      const raw = typeof args['limit'] === 'number' ? args['limit'] : 10;
      const limit = Math.min(
        Math.max(1, Math.floor(raw)),
        GIT_OUTPUT_LIMITS.logEntries,
      );
      const r = await git.run(ctx.agentId, open.repo, [
        'log',
        '--no-color',
        `--max-count=${limit}`,
        '--format=%h %ad %an%d %s',
        '--date=short',
      ]);
      if (r.exitCode !== 0) {
        return /does not have any commits/.test(r.stderr)
          ? { ok: true, content: 'No commits yet.' }
          : failed('git log', r);
      }
      return { ok: true, content: r.stdout.trimEnd() || 'No commits yet.' };
    },
  };
}

function branchTool(git: GitService): BuiltinTool {
  return {
    name: gitBranchMeta.name,
    description: gitBranchMeta.description,
    parameters: {
      type: 'object',
      properties: {
        repo: REPO_PARAM,
        name: {
          type: 'string',
          description: 'Branch to switch to; created if it does not exist.',
        },
        from: {
          type: 'string',
          description:
            'Where a new branch starts (branch or commit). Default: the current commit.',
        },
      },
      required: ['name'],
    },
    async execute(args, ctx) {
      const open = await openRepo(git, ctx, args);
      if (!open.ok) return open;
      const name = str(args, 'name');
      if (!name || !(await validBranch(git, ctx, open.repo, name))) {
        return { ok: false, error: 'name is not a valid branch name.' };
      }
      const from = str(args, 'from');
      if (from?.startsWith('-')) {
        return { ok: false, error: 'from must be a branch or commit.' };
      }
      const exists =
        (
          await git.run(ctx.agentId, open.repo, [
            'rev-parse',
            '--verify',
            '--quiet',
            `refs/heads/${name}`,
          ])
        ).exitCode === 0;
      const r = await git.run(
        ctx.agentId,
        open.repo,
        exists
          ? ['switch', name]
          : ['switch', '--create', name, ...(from ? [from] : [])],
      );
      if (r.exitCode !== 0) return failed('Switching branch', r);
      return {
        ok: true,
        content: exists
          ? `Switched to ${name}.`
          : `Created ${name}${from ? ` from ${from}` : ''} and switched to it.`,
      };
    },
  };
}

function commitTool(git: GitService): BuiltinTool {
  return {
    name: gitCommitMeta.name,
    description: gitCommitMeta.description,
    parameters: {
      type: 'object',
      properties: {
        repo: REPO_PARAM,
        message: {
          type: 'string',
          description:
            'Commit message: a short summary line, optionally a blank line and details.',
        },
        paths: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Files or folders to commit, relative to the repository. Default: every change.',
        },
      },
      required: ['message'],
    },
    async execute(args, ctx) {
      const open = await openRepo(git, ctx, args);
      if (!open.ok) return open;
      const message = str(args, 'message');
      if (!message) return { ok: false, error: 'message is required.' };
      const guard = await guardBranch(git, ctx, open.repo, 'commit', false);
      if ('error' in guard) return { ok: false, error: guard.error };
      const paths = Array.isArray(args['paths'])
        ? args['paths'].filter(
            (p): p is string => typeof p === 'string' && p.trim() !== '',
          )
        : [];
      const add = await git.run(ctx.agentId, open.repo, [
        'add',
        '--all',
        '--',
        ...(paths.length ? paths : ['.']),
      ]);
      if (add.exitCode !== 0) return failed('Staging', add);
      const staged = await git.run(ctx.agentId, open.repo, [
        'diff',
        '--cached',
        '--quiet',
      ]);
      if (staged.exitCode === 0) {
        return { ok: true, content: 'Nothing to commit: no changes.' };
      }
      const commit = await git.run(
        ctx.agentId,
        open.repo,
        ['commit', '--quiet', '--no-verify', '-m', message],
        { commit: true },
      );
      if (commit.exitCode !== 0) return failed('Commit', commit);
      const summary = await git.run(ctx.agentId, open.repo, [
        'show',
        '--no-color',
        '--stat',
        '--format=%h %s',
        'HEAD',
      ]);
      return {
        ok: true,
        content: `Committed on ${guard.branch}: ${summary.stdout.trim()}`,
      };
    },
  };
}

function pushTool(git: GitService): BuiltinTool {
  return {
    name: gitPushMeta.name,
    description: gitPushMeta.description,
    parameters: { type: 'object', properties: { repo: REPO_PARAM } },
    async execute(args, ctx) {
      const open = await openRepo(git, ctx, args);
      if (!open.ok) return open;
      const guard = await guardBranch(git, ctx, open.repo, 'push', true);
      if ('error' in guard) return { ok: false, error: guard.error };
      const remote = await git.run(ctx.agentId, open.repo, [
        'remote',
        'get-url',
        'origin',
      ]);
      if (remote.exitCode !== 0) {
        return {
          ok: false,
          error: 'This repository has no origin remote to push to.',
        };
      }
      const url = remote.stdout.trim();
      const github =
        /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(\.git)?\/?$/i.exec(url);
      if (github && !git.hasToken()) {
        return {
          ok: false,
          error: `No GitHub token. Ask the person to add one as ${GITHUB_TOKEN_SECRET} (Settings → MCP, GitHub Tools), then try again.`,
        };
      }
      const r = await git.run(
        ctx.agentId,
        open.repo,
        ['push', '--set-upstream', 'origin', `HEAD:refs/heads/${guard.branch}`],
        { network: true, ...(ctx.signal ? { signal: ctx.signal } : {}) },
      );
      if (r.exitCode !== 0) return failed('Push', r);
      const compare = github
        ? `\nOpen a pull request with the GitHub tools if you have them (head ${guard.branch}), or the person can at https://github.com/${github[1]}/${github[2]}/compare/${encodeURIComponent(guard.branch)}?expand=1`
        : '';
      return {
        ok: true,
        content: `Pushed ${guard.branch} to origin.${compare}`,
      };
    },
  };
}

/** Git tools for coding agents; push asks for approval like exec_run. */
export function createGitTools(git: GitService): BuiltinTool[] {
  return [
    cloneTool(git),
    initTool(git),
    statusTool(git),
    diffTool(git),
    logTool(git),
    branchTool(git),
    commitTool(git),
    pushTool(git),
  ];
}
