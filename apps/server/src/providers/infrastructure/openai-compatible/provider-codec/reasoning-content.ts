/**
 * The `reasoning_content` convention shared by DeepSeek and MiniMax (with
 * `reasoning_split: true`): thinking streams as `delta.reasoning_content`,
 * arrives as `message.reasoning_content`, and must be sent back on the
 * assistant message in later requests (both reject tool-call turns without
 * it). Providers that don't use the field simply never return it, so these
 * return null/undefined and nothing changes.
 */

/** The reasoning fragment in a streaming chunk, if any. */
export function readReasoningDelta(chunk: unknown): string | null {
  const choice = (chunk as { choices?: Array<{ delta?: unknown }> })
    ?.choices?.[0];
  if (!choice) return null;
  const delta = (choice as { delta?: { reasoning_content?: unknown } }).delta;
  return typeof delta?.reasoning_content === 'string'
    ? delta.reasoning_content
    : null;
}

/** The reasoning on a non-streaming response message, if any. */
export function readReasoningField(message: unknown): string | null {
  if (!message || typeof message !== 'object') return null;
  const field = (message as { reasoning_content?: unknown }).reasoning_content;
  return typeof field === 'string' ? field : null;
}

/** The stored reasoning to replay on an assistant message, if any. */
export function readStoredReasoning(message: unknown): string | undefined {
  if (!message || typeof message !== 'object') return undefined;
  const field = (message as { reasoningContent?: unknown }).reasoningContent;
  return typeof field === 'string' ? field : undefined;
}
