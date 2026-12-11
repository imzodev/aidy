/**
 * Per-agent run budget. When a run goes over it, the agent gets one last turn
 * without tools to summarize what it did and what is left, instead of being
 * cut off mid-task. Checked between tool rounds, so a single long step can
 * overrun the limit before the run winds down.
 */
export type AgentRunBudget = {
  /** Total tokens (prompt + completion) summed over every model call. */
  maxTokens?: number | undefined;
  /** Wall-clock seconds since the run started. */
  maxSeconds?: number | undefined;
};

export type RunBudgetExceeded = {
  kind: 'tokens' | 'time';
  limit: number;
  used: number;
};

export function checkRunBudget(
  budget: AgentRunBudget | undefined,
  usage: { totalTokens: number; elapsedMs: number },
): RunBudgetExceeded | undefined {
  if (
    budget?.maxTokens !== undefined &&
    usage.totalTokens >= budget.maxTokens
  ) {
    return { kind: 'tokens', limit: budget.maxTokens, used: usage.totalTokens };
  }
  const elapsedSeconds = Math.floor(usage.elapsedMs / 1000);
  if (budget?.maxSeconds !== undefined && elapsedSeconds >= budget.maxSeconds) {
    return { kind: 'time', limit: budget.maxSeconds, used: elapsedSeconds };
  }
  return undefined;
}

/** Instruction for the model's final, tool-less turn. */
export function runBudgetNotice(exceeded: RunBudgetExceeded): string {
  const what =
    exceeded.kind === 'tokens'
      ? `${exceeded.used} of ${exceeded.limit} tokens`
      : `${exceeded.used} of ${exceeded.limit} seconds`;
  return `This run has used its budget (${what}). Do not call any more tools. Reply to the user now: summarize what you did, what is left to do, and how they can continue.`;
}
