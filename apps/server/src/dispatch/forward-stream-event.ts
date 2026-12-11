import type { SubmitMessageStreamingInput } from '../sessions/types.js';
import type { RunEventEmitter } from './events.js';

/**
 * Relay one event from a streaming run onto the run event bus, where the
 * WebSocket layer and the in-progress buffer pick it up. Shared by the chat
 * handler and by runs the server continues after a restart.
 */
export function forwardStreamEvent(
  runEvents: RunEventEmitter,
  ids: { runId: string; sessionId: string; agentId: string },
  event: Parameters<SubmitMessageStreamingInput['onStreamEvent']>[0],
): void {
  switch (event.type) {
    case 'delta':
      runEvents.emitDelta({
        ...ids,
        content: event.content ?? '',
        delta: event.content ?? '',
      });
      break;
    case 'tool_call':
      runEvents.emitToolCall({ ...ids, toolCall: event.toolCall });
      break;
    case 'exec_output':
      runEvents.emitExecOutput({
        ...ids,
        toolCallId: event.toolCallId,
        stream: event.stream,
        chunk: event.data,
      });
      break;
    case 'tool_cancelled':
      runEvents.emitToolCancelled({ ...ids, toolCallId: event.toolCallId });
      break;
    case 'usage':
      // Reported once, with the completion event.
      break;
    case 'error':
      runEvents.emitFailed({
        ...ids,
        errorCode: event.error.code,
        errorMessage: event.error.message,
      });
      break;
    case 'choices':
      runEvents.emitChoices({
        ...ids,
        ...(event.question !== undefined && { question: event.question }),
        choices: event.choices,
        ...(event.ui !== undefined && { ui: event.ui }),
        ...(event.app !== undefined && { app: event.app }),
      });
      break;
  }
}

/** Emit `run.completed` for a finished run, with its usage and cost. */
export function emitRunCompleted(
  runEvents: RunEventEmitter,
  ids: { runId: string; sessionId: string; agentId: string },
  run: {
    finishReason?: string | null;
    promptTokens?: number | null;
    completionTokens?: number | null;
    totalTokens?: number | null;
    cacheReadTokens?: number | null;
    cacheCreationTokens?: number | null;
    cost?: number | null;
  },
): void {
  runEvents.emitCompleted({
    ...ids,
    finishReason: run.finishReason ?? 'stop',
    ...(run.promptTokens != null && {
      usage: {
        promptTokens: run.promptTokens,
        completionTokens: run.completionTokens ?? 0,
        totalTokens: run.totalTokens ?? 0,
        ...(run.cacheReadTokens != null && {
          cacheReadTokens: run.cacheReadTokens,
        }),
        ...(run.cacheCreationTokens != null && {
          cacheCreationTokens: run.cacheCreationTokens,
        }),
      },
    }),
    ...(run.cost != null && { cost: run.cost }),
  });
}
