import type { BuiltinTool } from '@aidyagent/runtime';
import type { ChatFileDeps } from './chat-file';
import { createMediaShareTool } from './share';

export { createMediaShareTool } from './share';
export type { MediaShareResult } from './share';
export { resolveChatFile, type ChatFileDeps } from './chat-file';

/**
 * Returns all media builtin tools backed by the given services.
 *
 * Register them selectively per-agent via `tools` in the agent config:
 *   "tools": ["media_share"]
 */
export function createMediaTools(deps: ChatFileDeps): BuiltinTool[] {
  return [createMediaShareTool(deps.workspace, deps.getAttachments)];
}
