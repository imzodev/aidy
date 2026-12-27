import { randomUUID } from 'node:crypto';
import type { SessionRunsStore } from '@aidyagent/db';
import {
  planInterruptedRuns,
  RUN_RESUME_NOTE,
  type RunResumeInfo,
} from '@aidyagent/shared-types';
import type { RunEventEmitter } from '../dispatch/events.js';
import {
  emitRunCompleted,
  forwardStreamEvent,
} from '../dispatch/forward-stream-event.js';
import { createLogger } from '../lib/logger.js';
import { stripThinking } from '../lib/message.js';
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
  sendToConversation?: (sessionId: string, text: string) => Promise<boolean>;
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
  const runId = randomUUID();
  const ids = { runId, sessionId: run.sessionId, agentId: run.agentId };
  const runEvents = deps.runEvents;
  runEvents?.emitQueued({ ...ids, origin: 'resume' });
  runEvents?.emitStarted({
    ...ids,
    providerId: run.providerId,
    modelId: run.modelId,
  });

  const result = await deps.sessionService.submitMessageStreaming({
    sessionId: run.sessionId,
    role: 'user',
    content: RUN_RESUME_NOTE,
    origin: 'resume',
    agentId: run.agentId,
    providerId: run.providerId,
    modelId: run.modelId,
    attended: info.attended,
    ...(info.approvalMode !== undefined && {
      approvalMode: info.approvalMode,
    }),
    runId,
    resumeOf: run.id,
    onStreamEvent: (event) => {
      if (runEvents) forwardStreamEvent(runEvents, ids, event);
    },
  });

  if (!result.ok) {
    if (result.error.code === 'cancelled') {
      runEvents?.emitRunCancelled(ids);
    } else {
      runEvents?.emitFailed({
        ...ids,
        errorCode: result.error.code,
        errorMessage: result.error.message,
      });
    }
    log.warn('Continued run failed', {
      runId: run.id,
      sessionId: run.sessionId,
      error: result.error,
    });
    return;
  }

  const finished = result.run as typeof result.run & {
    metadata?: Record<string, unknown> | null;
  };
  // A run that stopped to ask the person something already sent its card.
  if (finished.metadata?.['suspended'] === true) return;

  if (runEvents) emitRunCompleted(runEvents, ids, finished);

  if (info.kind === 'channel' && deps.sendToConversation) {
    const text = stripThinking(result.assistantMessage.content ?? '').trim();
    if (text) await deps.sendToConversation(run.sessionId, text);
  }
  log.info('Continued interrupted run', {
    runId: run.id,
    sessionId: run.sessionId,
  });
}
