import type { BuiltinTool } from '@aidyagent/runtime';
import { kindForMimeType } from '../../attachments/service';
import { mediaShareMeta } from '../catalog';
import { resolveChatFile, type ChatFileDeps } from './chat-file.js';

/**
 * Payload the session service reads off the tool result to register the
 * shared file as a message attachment (the tool itself can't — the tool
 * result message doesn't exist until after execution).
 */
export type MediaShareResult = {
  /** Absolute path of the file on disk (stays in place, never copied). */
  absolutePath: string;
  mimeType: string;
  /** Display name shown in the chat (defaults to the file basename). */
  name: string;
};

/**
 * media_share
 *
 * Shares an existing file (image, audio, video or PDF) in the chat so the
 * person can see, play or open it: inline in the web app, or sent along with
 * the reply on WhatsApp and Discord. The tool validates the file (exists, is a
 * file, is a supported media type, fits the size cap) and returns a
 * {@link MediaShareResult} payload; the session service then registers the
 * attachment on the tool result message.
 *
 * Validation lives here (not in the attachment service) so failures come
 * back as tool errors the agent can read and act on.
 */
export function createMediaShareTool(
  workspace: ChatFileDeps['workspace'],
  getAttachments?: ChatFileDeps['getAttachments'],
): BuiltinTool {
  return {
    name: mediaShareMeta.name,
    description: mediaShareMeta.description,
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description:
            'Relative path of the media file within the workspace, e.g. "media/chart.png", or "attachment:<id>" for a file received in this chat',
        },
        name: {
          type: 'string',
          description:
            'Optional display name for the chat attachment. Defaults to the file name.',
        },
      },
      required: ['path'],
    },
    async execute(args, ctx) {
      const filePath = args['path'];
      const displayName = args['name'];

      if (typeof filePath !== 'string' || !filePath) {
        return { ok: false, error: 'path is required and must be a string' };
      }
      if (displayName !== undefined && typeof displayName !== 'string') {
        return { ok: false, error: 'name must be a string when provided' };
      }

      const found = await resolveChatFile(
        { workspace, getAttachments },
        ctx,
        filePath,
        displayName,
      );
      if (!found.ok) return found;
      const { path, mimeType, name } = found.file;
      const media: MediaShareResult = { absolutePath: path, mimeType, name };
      return {
        ok: true,
        content: `Shared ${kindForMimeType(mimeType)} "${name}" in chat.`,
        media,
      };
    },
  };
}
