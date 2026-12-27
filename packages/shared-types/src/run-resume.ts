/**
 * Resuming agent runs that a server restart cut off.
 *
 * A run is tagged resumable when it starts (stored as `metadata.resume` on the
 * run row). On the next startup, a run still marked `running` with that tag is
 * closed as interrupted and continued by a new run in the same session. The
 * transcript is already saved message by message, so the new run picks up
 * from the last saved step.
 */

import {
  AGENT_ATTENDED_APPROVAL_VALUES,
  type RunStarter,
  type ToolApprovalMode,
} from './tool-approval.js';

/** Who started the run, which decides where the continued reply goes. */
export const RUN_RESUME_KINDS = ['chat', 'channel'] as const;
export type RunResumeKind = (typeof RUN_RESUME_KINDS)[number];

export type RunResumeInfo = {
  kind: RunResumeKind;
  /** Whether a person was watching the original run (approval cards). */
  attended: boolean;
  /** The manual/auto choice of the chat, which the server doesn't store. */
  approvalMode?: ToolApprovalMode;
  /** Who was behind the run, so continuing it asks the same person. */
  startedBy?: RunStarter;
};

/** Runs older than this when the server comes back are not continued. */
export const RUN_RESUME_MAX_AGE_MS = 30 * 60 * 1000;

/**
 * The message the continued run starts from. It is read by the model and
 * shown in the transcript, so it is written for both.
 */
export const RUN_RESUME_NOTE =
  '[Aidy restarted while you were working on this. Continue from where you ' +
  'stopped. A tool call that has no result did not finish or its result was ' +
  'lost: check what it changed before running it again.]';

export type InterruptedRun = {
  id: string;
  sessionId: string;
  startedAt: Date | string | null;
  createdAt: Date | string;
  metadata: Record<string, unknown> | null;
};

export type InterruptedRunPlan<T extends InterruptedRun> = {
  resume: { run: T; info: RunResumeInfo }[];
  fail: T[];
};

/** Written by the server, so only the shape is checked. */
function readStarter(value: unknown): RunStarter | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { driver, sessionId, agentId } = value as Partial<RunStarter>;
  return driver && sessionId && agentId ? (value as RunStarter) : undefined;
}

export function readRunResumeInfo(
  metadata: Record<string, unknown> | null | undefined,
): RunResumeInfo | undefined {
  const value = metadata?.['resume'];
  if (typeof value !== 'object' || value === null) return undefined;
  const kind = (value as { kind?: unknown }).kind;
  const attended = (value as { attended?: unknown }).attended;
  if (!RUN_RESUME_KINDS.some((k) => k === kind)) return undefined;
  const mode = (value as { approvalMode?: unknown }).approvalMode;
  const approvalMode = AGENT_ATTENDED_APPROVAL_VALUES.find((m) => m === mode);
  const startedBy = readStarter((value as { startedBy?: unknown }).startedBy);
  return {
    kind: kind as RunResumeKind,
    attended: attended === true,
    ...(approvalMode !== undefined && { approvalMode }),
    ...(startedBy !== undefined && { startedBy }),
  };
}

/**
 * Split the runs left `running` by a previous process into those to continue
 * and those to close as failed. Only the newest run of a session is continued,
 * and only if it was tagged resumable and started recently.
 */
export function planInterruptedRuns<T extends InterruptedRun>(
  runs: readonly T[],
  now: number,
  maxAgeMs: number = RUN_RESUME_MAX_AGE_MS,
): InterruptedRunPlan<T> {
  const startedMs = (run: T): number =>
    new Date(run.startedAt ?? run.createdAt).getTime();
  const newest = new Map<string, T>();
  for (const run of runs) {
    const current = newest.get(run.sessionId);
    if (!current || startedMs(run) > startedMs(current)) {
      newest.set(run.sessionId, run);
    }
  }

  const plan: InterruptedRunPlan<T> = { resume: [], fail: [] };
  for (const run of runs) {
    const info = readRunResumeInfo(run.metadata);
    const fresh = now - startedMs(run) <= maxAgeMs;
    if (info && fresh && newest.get(run.sessionId) === run) {
      plan.resume.push({ run, info });
    } else {
      plan.fail.push(run);
    }
  }
  return plan;
}
