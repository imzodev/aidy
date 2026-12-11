import type { RunTrace } from './run-trace.js';

/**
 * Eval harness: a task is a prompt plus checks over what the agent said and
 * did. Checks read the reply and the run trace, so they judge behaviour (tools
 * used, failures, tokens), not just wording.
 */
export type EvalCheck =
  | { type: 'reply_contains'; value: string }
  | { type: 'reply_not_contains'; value: string }
  | { type: 'reply_matches'; pattern: string }
  | { type: 'tool_called'; name: string }
  | { type: 'tool_not_called'; name: string }
  | { type: 'max_tool_calls'; value: number }
  | { type: 'max_failures'; value: number }
  | { type: 'max_tokens'; value: number }
  | { type: 'max_completion_tokens'; value: number };

export type EvalTask = {
  id: string;
  description: string;
  prompt: string;
  checks: EvalCheck[];
};

/** What one task run produced, as seen by the checks. */
export type EvalOutcome = {
  reply: string;
  trace: RunTrace;
};

export type EvalCheckResult = {
  check: EvalCheck;
  passed: boolean;
  detail: string;
};

export type EvalTaskResult = {
  taskId: string;
  passed: boolean;
  /** Fraction of checks passed, 0..1. */
  score: number;
  checks: EvalCheckResult[];
  durationMs: number;
  tokens: number;
  toolCalls: number;
  /** Set when the task could not run at all (server or provider error). */
  error?: string | undefined;
};

export type EvalReport = {
  startedAt: string;
  agentId?: string | undefined;
  model?: string | undefined;
  results: EvalTaskResult[];
  passed: number;
  total: number;
};

function runCheck(check: EvalCheck, outcome: EvalOutcome): EvalCheckResult {
  const { reply, trace } = outcome;
  const lower = reply.toLowerCase();
  const toolNames = trace.spans
    .filter((s) => s.kind === 'tool')
    .map((s) => s.name);
  const tokens = trace.totals.promptTokens + trace.totals.completionTokens;
  const result = (passed: boolean, detail: string): EvalCheckResult => ({
    check,
    passed,
    detail,
  });

  switch (check.type) {
    case 'reply_contains':
      return result(
        lower.includes(check.value.toLowerCase()),
        `reply should contain "${check.value}"`,
      );
    case 'reply_not_contains':
      return result(
        !lower.includes(check.value.toLowerCase()),
        `reply should not contain "${check.value}"`,
      );
    case 'reply_matches': {
      let matched = false;
      try {
        matched = new RegExp(check.pattern, 'i').test(reply);
      } catch {
        return result(false, `invalid pattern /${check.pattern}/`);
      }
      return result(matched, `reply should match /${check.pattern}/`);
    }
    case 'tool_called':
      return result(
        toolNames.includes(check.name),
        `tool "${check.name}" should be called`,
      );
    case 'tool_not_called':
      return result(
        !toolNames.includes(check.name),
        `tool "${check.name}" should not be called`,
      );
    case 'max_tool_calls':
      return result(
        trace.totals.toolCalls <= check.value,
        `tool calls ${trace.totals.toolCalls} <= ${check.value}`,
      );
    case 'max_failures':
      return result(
        trace.totals.failures <= check.value,
        `failed steps ${trace.totals.failures} <= ${check.value}`,
      );
    case 'max_completion_tokens':
      return result(
        trace.totals.completionTokens <= check.value,
        `completion tokens ${trace.totals.completionTokens} <= ${check.value}`,
      );
    case 'max_tokens':
      return result(
        tokens <= check.value,
        `tokens ${tokens} <= ${check.value}`,
      );
  }
}

/** Score one task's outcome; a task passes only when every check passes. */
export function scoreEvalTask(
  task: EvalTask,
  outcome: EvalOutcome,
  durationMs: number,
): EvalTaskResult {
  const checks = task.checks.map((c) => runCheck(c, outcome));
  const passedCount = checks.filter((c) => c.passed).length;
  return {
    taskId: task.id,
    passed: passedCount === checks.length,
    score: checks.length === 0 ? 1 : passedCount / checks.length,
    checks,
    durationMs,
    tokens:
      outcome.trace.totals.promptTokens + outcome.trace.totals.completionTokens,
    toolCalls: outcome.trace.totals.toolCalls,
  };
}
