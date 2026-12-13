import { resolve } from 'node:path';
import {
  CODE_CHECK_LIMITS,
  CODE_CHECK_TIMEOUT_MS,
  type CodeCheckCommand,
  type CodeCheckResult,
} from '@aidyagent/shared-types';
import type { ExecService } from '../exec/service.js';

// ANSI colour codes make the output unreadable for the model.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

/** `src/a.ts:12:5`, `src/a.ts(12,5)`, `  --> src/main.rs:3:9`, `a.py:4:1:`. */
const LOCATION =
  /(?:^|\s|-->\s*)[\w@./\\-]+\.[A-Za-z0-9]+(?::\d+(?::\d+)?|\(\d+,\d+\))/;
const SUMMARY =
  /\b(error|errors|failed|failing|fail|warning|problems?|panicked|Traceback|FAIL|✖|×)\b/i;

/**
 * The lines of a check's output worth showing the model: locations and
 * error/summary lines, else the tail of the output. Capped so a broken
 * build can't flood the context.
 */
export function extractDiagnostics(output: string): {
  lines: string[];
  truncated: boolean;
} {
  const all = output
    .replace(ANSI, '')
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== '');
  let picked = all.filter((l) => LOCATION.test(l) || SUMMARY.test(l));
  if (picked.length === 0) picked = all.slice(-15);
  const lines: string[] = [];
  let chars = 0;
  let truncated = false;
  for (const line of picked) {
    const clipped = line.length > 300 ? `${line.slice(0, 300)}…` : line;
    if (
      lines.length >= CODE_CHECK_LIMITS.maxLines ||
      chars + clipped.length > CODE_CHECK_LIMITS.maxChars
    ) {
      truncated = true;
      break;
    }
    lines.push(clipped);
    chars += clipped.length + 1;
  }
  return { lines, truncated };
}

async function runOne(
  exec: ExecService,
  workspaceRoot: string,
  check: CodeCheckCommand,
  signal: AbortSignal | undefined,
): Promise<CodeCheckResult> {
  const result = await exec.run(
    check.command,
    resolve(workspaceRoot, check.cwd),
    {
      writableRoot: workspaceRoot,
      timeoutMs: CODE_CHECK_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
    },
  );
  const ok = result.exitCode === 0 && !result.timedOut;
  const { lines, truncated } = ok
    ? { lines: [], truncated: false }
    : extractDiagnostics(`${result.stdout}\n${result.stderr}`);
  return {
    ...check,
    ok,
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    diagnostics: lines,
    truncated,
  };
}

/**
 * Runs the checks in the agent's sandbox. Typecheck and lint run side by
 * side; tests run after them, since they are the slow part.
 */
export async function runCodeChecks(
  exec: ExecService,
  workspaceRoot: string,
  checks: readonly CodeCheckCommand[],
  signal?: AbortSignal,
): Promise<CodeCheckResult[]> {
  const fast = checks.filter((c) => c.kind !== 'test');
  const tests = checks.filter((c) => c.kind === 'test');
  const results = await Promise.all(
    fast.map((c) => runOne(exec, workspaceRoot, c, signal)),
  );
  for (const c of tests) {
    results.push(await runOne(exec, workspaceRoot, c, signal));
  }
  return results;
}

/** The report the model reads. */
export function formatCodeCheckReport(
  results: readonly CodeCheckResult[],
): string {
  if (results.length === 0) {
    return 'No checks found for this project (no typecheck, lint or test command detected). Set codeChecks.commands on the agent to add some.';
  }
  const failed = results.filter((r) => !r.ok).length;
  const head =
    failed === 0
      ? `All ${results.length} check${results.length === 1 ? '' : 's'} passed.`
      : `${failed} of ${results.length} check${results.length === 1 ? '' : 's'} failed.`;
  const blocks = results.map((r) => {
    const where = r.cwd === '.' ? '' : ` (in ${r.cwd})`;
    if (r.ok) return `✓ ${r.kind}: ${r.command}${where}`;
    const status = r.timedOut ? 'timed out' : `exit code ${r.exitCode}`;
    return [
      `✗ ${r.kind}: ${r.command}${where} — ${status}`,
      ...r.diagnostics.map((l) => `  ${l}`),
      ...(r.truncated ? ['  … more output cut; fix these first.'] : []),
    ].join('\n');
  });
  return [head, ...blocks].join('\n');
}
