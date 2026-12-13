/**
 * Git tools for coding agents: local repository work (status, diff, branch,
 * commit) plus pushing to GitHub. Opening pull requests is left to a GitHub
 * MCP server, which reads the same token.
 */

/**
 * Named secret holding the GitHub token. The preinstalled GitHub MCP server
 * uses the same name, so one pasted token covers both pushing and PRs.
 */
export const GITHUB_TOKEN_SECRET = 'GITHUB_PERSONAL_ACCESS_TOKEN';

/** Who the agent's commits are written as. */
export interface GitAuthor {
  name: string;
  email: string;
}

/** Outcome of one git invocation. */
export interface GitRunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
}

export interface GitRunOptions {
  /** Talks to a remote: longer timeout and, for github.com, the token. */
  network?: boolean;
  /** Writes commits: sets the agent's author and committer. */
  commit?: boolean;
  signal?: AbortSignal;
}

/** Caps on what git tools hand back to the model. */
export const GIT_OUTPUT_LIMITS = {
  diffLines: 400,
  diffChars: 24_000,
  logEntries: 50,
} as const;

export const GIT_LOCAL_TIMEOUT_MS = 30_000;
export const GIT_NETWORK_TIMEOUT_MS = 180_000;
