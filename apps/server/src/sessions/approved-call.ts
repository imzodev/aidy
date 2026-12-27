import {
  ok,
  type ModelStreamEvent,
  type ProviderResult,
} from '@aidyagent/runtime';
import type { HeldToolCall } from '@aidyagent/shared-types';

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
