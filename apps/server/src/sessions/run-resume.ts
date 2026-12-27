import type { SessionRunsStore } from '@aidyagent/db';
import {
  planInterruptedRuns,
  RUN_RESUME_NOTE,
  type ChannelReply,
  type RunResumeInfo,
} from '@aidyagent/shared-types';
import type { RunEventEmitter } from '../dispatch/events.js';
import { createLogger } from '../lib/logger.js';
import { startServerRun } from './server-run.js';
import type { SessionMessageService } from './service.js';

const log = createLogger('run-resume');

/**
 * Wait before continuing, so MCP servers can reconnect and open browser tabs
 * can re-subscribe to their session before the continued run starts.
 */
const RESUME_DELAY_MS = 5_000;

/**
 * Deal with the runs a previous process left `running`. Runs tagged resumable
 * (web chat, chat channels) that started recently are closed as interrupted
 * and continued by a new run in the same session; the rest are failed as
 * stuck, as before. Returns a function that cancels continuations that have
 * not started yet, for shutdown.
 */
export async function recoverInterruptedRuns(deps: {
  runsRepo: Pick<SessionRunsStore, 'listRunning' | 'markFailed'>;
  sessionService: Pick<SessionMessageService, 'submitMessageStreaming'>;
  runEvents?: RunEventEmitter;
  /** Sends a reply to the chat channel a session came from. */
  sendToConversation?: (
    sessionId: string,
    reply: ChannelReply,
  ) => Promise<boolean>;
  now?: number;
  delayMs?: number;
}): Promise<() => void> {
  const running = await deps.runsRepo.listRunning();
  const plan = planInterruptedRuns(running, deps.now ?? Date.now());

  for (const run of plan.fail) {
    await deps.runsRepo.markFailed(run.id, {
      errorCode: 'STUCK',
      errorMessage:
        'Run did not reach a terminal state and was reaped as stuck.',
    });
  }
  if (plan.fail.length > 0) {
    log.warn(`Reaped ${plan.fail.length} stuck run(s)`);
  }

  const timers: NodeJS.Timeout[] = [];
  for (const { run, info } of plan.resume) {
    await deps.runsRepo.markFailed(run.id, {
      errorCode: 'INTERRUPTED',
      errorMessage:
        'The server restarted during this run. It was continued in a new run.',
    });
    const timer = setTimeout(() => {
      continueRun(deps, run, info).catch((err: unknown) => {
        log.error('Failed to continue interrupted run', {
          runId: run.id,
          sessionId: run.sessionId,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }, deps.delayMs ?? RESUME_DELAY_MS);
    timer.unref();
    timers.push(timer);
  }
  if (plan.resume.length > 0) {
    log.info(`Continuing ${plan.resume.length} interrupted run(s)`);
  }

  return () => {
    for (const timer of timers) clearTimeout(timer);
  };
}

async function continueRun(
  deps: Parameters<typeof recoverInterruptedRuns>[0],
  run: {
    id: string;
    sessionId: string;
    agentId: string;
    providerId: string;
    modelId: string;
  },
  info: RunResumeInfo,
): Promise<void> {
  const result = await startServerRun(deps, {
    sessionId: run.sessionId,
    content: RUN_RESUME_NOTE,
    origin: 'resume',
    agentId: run.agentId,
    providerId: run.providerId,
    modelId: run.modelId,
    attended: info.attended,
    ...(info.approvalMode !== undefined && {
      approvalMode: info.approvalMode,
    }),
    ...(info.startedBy !== undefined && { startedBy: info.startedBy }),
    resumeOf: run.id,
  });

  if (!result.ok) {
    log.warn('Continued run failed', {
      runId: run.id,
      sessionId: run.sessionId,
      error: result.error,
    });
    return;
  }
  // A run that stopped to ask the person something already sent its card.
  if (result.suspended) return;

  if (info.kind === 'channel' && deps.sendToConversation) {
    await deps.sendToConversation(run.sessionId, result);
  }
  log.info('Continued interrupted run', {
    runId: run.id,
    sessionId: run.sessionId,
  });
}
