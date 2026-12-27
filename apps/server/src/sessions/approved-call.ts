import {
  ok,
  type ModelStreamEvent,
  type ProviderResult,
} from '@aidyagent/runtime';
import type { HeldToolCall, RunStarter } from '@aidyagent/shared-types';

/** The tool call id an approved call gets in the run that makes it. */
export const approvedCallId = (runId: string): string => `approved_${runId}`;

/**
 * Whose approvals a run may use. The card's approvals belong to the web chat
 * they were given in; a customer writing in the same session gets none of them.
 */
export const approvalKey = (
  sessionId: string,
  startedBy: RunStarter,
): string =>
  startedBy.driver === 'web' && startedBy.sessionId === sessionId
    ? sessionId
    : `${sessionId}#${startedBy.driver}`;

/**
 * An approved call in the shape of a model turn that makes it. A run that
 * answers an approval starts from this instead of asking the model to repeat
 * the call: a model rewords long arguments such as an email, which would ask
 * for approval again or run something the person never saw.
 */
export async function* approvedCallTurn(
  call: HeldToolCall,
  id: string,
): AsyncIterable<ProviderResult<ModelStreamEvent>> {
  const timestamp = new Date().toISOString();
  yield ok({
    type: 'stream.tool_call',
    timestamp,
    id,
    toolCall: {
      id,
      name: call.name,
      arguments: JSON.stringify(call.arguments),
    },
  });
  yield ok({
    type: 'stream.finished',
    timestamp,
    id,
    finishReason: 'tool_calls',
    ...(call.reasoningContent !== undefined && {
      reasoningContent: call.reasoningContent,
    }),
  });
}
