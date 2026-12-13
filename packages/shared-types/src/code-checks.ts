/**
 * Code checks (typecheck, lint, tests) the coding agent runs after editing,
 * through the code_check tool or automatically before it finishes.
 */

export const CODE_CHECK_KINDS = ['typecheck', 'lint', 'test'] as const;
export type CodeCheckKind = (typeof CODE_CHECK_KINDS)[number];

/** One check to run; `cwd` is relative to the agent workspace. */
export type CodeCheckCommand = {
  kind: CodeCheckKind;
  command: string;
  cwd: string;
};

export type CodeCheckResult = CodeCheckCommand & {
  ok: boolean;
  exitCode: number;
  timedOut: boolean;
  /** The useful lines of the output (file:line errors, summaries). */
  diagnostics: string[];
  /** True when diagnostics were cut to fit. */
  truncated: boolean;
};

/**
 * Per-agent settings. `auto` (default on for agents with code_edit) runs the
 * checks when the agent is about to finish after editing; `tests` adds the
 * test command to that automatic run (default off: tests are slow).
 * `commands`, when set, replace the commands detected from the project.
 */
export type AgentCodeChecks = {
  auto?: boolean | undefined;
  tests?: boolean | undefined;
  commands?:
    | Array<{ kind: CodeCheckKind; command: string; cwd?: string | undefined }>
    | undefined;
};

/** Package managers a Node project may use, from its lockfile. */
export type NodePackageManager = 'pnpm' | 'yarn' | 'bun' | 'npm';

/** Most fix rounds the automatic check asks for in one run. */
export const MAX_AUTO_CHECK_ROUNDS = 2;

/** Longest a single check may run. */
export const CODE_CHECK_TIMEOUT_MS = 180_000;

/** Caps on what a check reports back to the model. */
export const CODE_CHECK_LIMITS = {
  maxLines: 40,
  maxChars: 4000,
} as const;

/** Arguments of the code_check tool. */
export type CodeCheckArgs = {
  path?: string;
  include?: CodeCheckKind[];
};

/** What the automatic check decided at the end of a round. */
export type AutoCheckDecision =
  | { action: 'none' }
  | { action: 'run' }
  | { action: 'nudge' };
