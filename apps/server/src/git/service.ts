import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  GIT_LOCAL_TIMEOUT_MS,
  GIT_NETWORK_TIMEOUT_MS,
  type GitAuthor,
  type GitRunOptions,
  type GitRunResult,
} from '@aidyagent/shared-types';
import { buildScrubbedEnv } from '../exec/env.js';
import type { WorkspaceService } from '../workspace/service.js';

const TOKEN_HOST = 'https://github.com/';

/**
 * Repo config entries that make git run a program of the repo's choosing.
 * An agent can write `.git/config` with its file tools, so a repo that sets
 * any of them is refused rather than trusted.
 */
const UNSAFE_REPO_CONFIG =
  /^\s*(\[(filter|include|includeIf)\b|(fsmonitor|sshcommand|askpass|textconv|hookspath|program|external|editor|pager|helper|command|uploadpack|receivepack)\s*=)/im;

/** Empty files git is pointed at instead of the host's own config and hooks. */
function isolationPaths(): { config: string; hooks: string } {
  const base = join(tmpdir(), 'aidy-git');
  const config = join(base, 'empty.gitconfig');
  const hooks = join(base, 'no-hooks');
  if (!existsSync(hooks)) mkdirSync(hooks, { recursive: true });
  if (!existsSync(config)) writeFileSync(config, '');
  return { config, hooks };
}

export function isInsideDir(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Runs git for an agent, inside its workspace, without the host's git
 * config, credentials or hooks, and without any transport but https. The
 * GitHub token goes only to github.com, as a header passed through the
 * environment, so it never lands in `.git/config` or the process list.
 */
export class GitService {
  constructor(
    private readonly workspace: WorkspaceService,
    private readonly options: {
      getToken: () => string | undefined;
      getAuthor: (agentId: string) => GitAuthor;
      /** Transports git may use; tests add `file`. */
      allowProtocols?: string;
      binary?: string;
    },
  ) {}

  workspaceRoot(agentId: string): string {
    return this.workspace.getWorkspacePath(agentId);
  }

  hasToken(): boolean {
    return Boolean(this.options.getToken());
  }

  /** Absolute path for a workspace-relative path, or undefined if outside. */
  resolvePath(agentId: string, path: string | undefined): string | undefined {
    const root = this.workspaceRoot(agentId);
    const full = resolve(root, path?.trim() || '.');
    return isInsideDir(root, full) ? full : undefined;
  }

  /** Top folder of the repo holding `dir`, if it is inside the workspace. */
  async repoRoot(agentId: string, dir: string): Promise<string | undefined> {
    if (!existsSync(dir)) return undefined;
    const r = await this.run(agentId, dir, ['rev-parse', '--show-toplevel']);
    if (r.exitCode !== 0) return undefined;
    const top = resolve(r.stdout.trim());
    return isInsideDir(this.workspaceRoot(agentId), top) ? top : undefined;
  }

  /** Why git must not run in this repo, if anything. */
  unsafeConfig(repo: string): string | undefined {
    const path = join(repo, '.git', 'config');
    if (!existsSync(path)) return undefined;
    const match = UNSAFE_REPO_CONFIG.exec(readFileSync(path, 'utf8'));
    return match
      ? `The repo's .git/config sets "${match[1]?.trim()}", which can run programs; git tools won't run in it.`
      : undefined;
  }

  async ensureWorkspace(agentId: string): Promise<void> {
    await this.workspace.ensureWorkspace(agentId);
  }

  run(
    agentId: string,
    cwd: string,
    args: readonly string[],
    opts: GitRunOptions = {},
  ): Promise<GitRunResult> {
    const { config, hooks } = isolationPaths();
    const token = opts.network ? this.options.getToken() : undefined;
    const auth = token
      ? `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`
      : undefined;
    const settings: [string, string][] = [
      ['core.hooksPath', hooks],
      ['core.fsmonitor', 'false'],
      ['core.sshCommand', ''],
      ['core.askPass', ''],
      ['credential.helper', ''],
      ['commit.gpgSign', 'false'],
      ['tag.gpgSign', 'false'],
      ['protocol.allow', 'never'],
      ...(this.options.allowProtocols ?? 'https')
        .split(':')
        .map((p): [string, string] => [`protocol.${p}.allow`, 'always']),
      ...(auth
        ? [[`http.${TOKEN_HOST}.extraHeader`, auth] as [string, string]]
        : []),
    ];
    const author = opts.commit ? this.options.getAuthor(agentId) : undefined;
    const env: NodeJS.ProcessEnv = {
      ...buildScrubbedEnv(),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: config,
      GIT_CEILING_DIRECTORIES: dirname(this.workspaceRoot(agentId)),
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never',
      GIT_CONFIG_COUNT: String(settings.length),
      ...Object.fromEntries(
        settings.flatMap(([key, value], i) => [
          [`GIT_CONFIG_KEY_${i}`, key],
          [`GIT_CONFIG_VALUE_${i}`, value],
        ]),
      ),
      ...(author && {
        GIT_AUTHOR_NAME: author.name,
        GIT_AUTHOR_EMAIL: author.email,
        GIT_COMMITTER_NAME: author.name,
        GIT_COMMITTER_EMAIL: author.email,
      }),
    };
    const secrets = [token, auth].filter((s): s is string => Boolean(s));
    const scrub = (text: string) =>
      secrets.reduce((t, s) => t.split(s).join('***'), text);

    return new Promise((done) => {
      execFile(
        this.options.binary ?? 'git',
        [...args],
        {
          cwd,
          env,
          timeout: opts.network ? GIT_NETWORK_TIMEOUT_MS : GIT_LOCAL_TIMEOUT_MS,
          maxBuffer: 16 * 1024 * 1024,
          windowsHide: true,
          ...(opts.signal ? { signal: opts.signal } : {}),
        },
        (error, stdout, stderr) => {
          const failure = error as
            | (Error & { code?: number | string; killed?: boolean })
            | null;
          done({
            stdout: scrub(String(stdout)),
            stderr: scrub(
              String(stderr) ||
                (failure && typeof failure.code !== 'number'
                  ? failure.message
                  : ''),
            ),
            exitCode: failure
              ? typeof failure.code === 'number'
                ? failure.code
                : 1
              : 0,
            timedOut: Boolean(failure?.killed),
          });
        },
      );
    });
  }

  /**
   * The branch the remote treats as main, or undefined without an origin.
   */
  async defaultBranch(
    agentId: string,
    repo: string,
  ): Promise<string | undefined> {
    const head = await this.run(agentId, repo, [
      'symbolic-ref',
      '--quiet',
      '--short',
      'refs/remotes/origin/HEAD',
    ]);
    if (head.exitCode === 0 && head.stdout.trim()) {
      return head.stdout.trim().replace(/^origin\//, '');
    }
    const remote = await this.run(agentId, repo, [
      'remote',
      'get-url',
      'origin',
    ]);
    if (remote.exitCode !== 0) return undefined;
    for (const name of ['main', 'master']) {
      const ref = await this.run(agentId, repo, [
        'rev-parse',
        '--verify',
        '--quiet',
        `refs/remotes/origin/${name}`,
      ]);
      if (ref.exitCode === 0) return name;
    }
    return 'main';
  }

  /** Current branch name, or undefined when HEAD is detached. */
  async currentBranch(
    agentId: string,
    repo: string,
  ): Promise<string | undefined> {
    const r = await this.run(agentId, repo, [
      'symbolic-ref',
      '--quiet',
      '--short',
      'HEAD',
    ]);
    return r.exitCode === 0 ? r.stdout.trim() || undefined : undefined;
  }
}
