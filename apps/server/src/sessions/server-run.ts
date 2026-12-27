import { randomUUID } from 'node:crypto';
import type { RunEventEmitter } from '../dispatch/events.js';
import {
  emitRunCompleted,
  forwardStreamEvent,
} from '../dispatch/forward-stream-event.js';
import { stripThinking } from '../lib/message.js';
import type { OutgoingChannelFile } from '@aidyagent/shared-types';
import type { SessionMessageService } from './service.js';
import type { SubmitMessageInput } from './types.js';

export type ServerRunDeps = {
  sessionService: Pick<SessionMessageService, 'submitMessageStreaming'>;
  runEvents?: RunEventEmitter | undefined;
};

export type ServerRunResult =
  | {
      ok: true;
      /** Database id of the run. */
      runId: string;
      /** The reply, without the model's thinking. */
      text: string;
      /** Files to send with it, if the chat is on a channel. */
      files: OutgoingChannelFile[];
      /** It stopped on a card for the person, which is already on screen. */
      suspended: boolean;
    }
  | { ok: false; error: { code: string; message: string } };

/**
 * Starts a run the person didn't start by writing, such as one that continues
 * after a restart or acts on an approval. Open web tabs see it live.
 */
export async function startServerRun(
  deps: ServerRunDeps,
  input: Omit<SubmitMessageInput, 'role'> & { agentId: string },
): Promise<ServerRunResult> {
  const { runEvents } = deps;
  const runId = randomUUID();
  const ids = { runId, sessionId: input.sessionId, agentId: input.agentId };
  runEvents?.emitQueued({ ...ids, origin: 'resume' });
  runEvents?.emitStarted({
    ...ids,
    providerId: input.providerId ?? 'default',
    modelId: input.modelId ?? 'default',
  });

  const result = await deps.sessionService.submitMessageStreaming({
    ...input,
    role: 'user',
    runId,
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
    return { ok: false, error: result.error };
  }

  const run = result.run as typeof result.run & {
    metadata?: Record<string, unknown> | null;
  };
  // A run that stopped on a card has no reply, whatever its type says.
  const reply = result.assistantMessage as
    | typeof result.assistantMessage
    | undefined;
  if (!reply || run.metadata?.['suspended'] === true) {
    return { ok: true, runId: run.id, text: '', files: [], suspended: true };
  }
  if (runEvents) emitRunCompleted(runEvents, ids, run);
  return {
    ok: true,
    runId: run.id,
    text: stripThinking(reply.content ?? '').trim(),
    files: result.sharedFiles ?? [],
    suspended: false,
  };
}
