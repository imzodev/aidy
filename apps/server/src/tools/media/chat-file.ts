import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import type { BuiltinToolContext } from '@aidyagent/runtime';
import {
  ATTACHMENT_REF_PREFIX,
  type ChatFileResult,
} from '@aidyagent/shared-types';
import {
  MAX_TOOL_OUTPUT_BYTES,
  kindForMimeType,
  mimeTypeForPath,
  type AttachmentService,
} from '../../attachments/service.js';
import {
  WorkspaceError,
  type WorkspaceService,
} from '../../workspace/service.js';

export type ChatFileDeps = {
  workspace: Pick<WorkspaceService, 'validatePath'>;
  /** Files received in chats; absent without a database. */
  getAttachments?:
    | (() => Pick<AttachmentService, 'findById'> | undefined)
    | undefined;
};

/** What the file parameter of a tool accepts. */
export const CHAT_FILE_FORMATS =
  'png/jpg/jpeg/gif/webp images, wav/mp3/m4a/ogg/webm/flac/aac audio, mp4/webm/ogv video, pdf documents';

/**
 * Finds the file a tool call names: a path in the agent's workspace, or
 * `attachment:<id>` for one received in this same chat. The error is written
 * for the agent, which can then fix the call.
 */
export async function resolveChatFile(
  deps: ChatFileDeps,
  ctx: Pick<BuiltinToolContext, 'agentId' | 'sessionId'>,
  ref: string,
  displayName?: string,
): Promise<ChatFileResult> {
  const name = displayName?.trim();
  if (ref.startsWith(ATTACHMENT_REF_PREFIX)) {
    const id = ref.slice(ATTACHMENT_REF_PREFIX.length).trim();
    const attachment = await deps.getAttachments?.()?.findById(id);
    // Another chat's file is as good as missing: it belongs to someone else.
    if (!attachment || attachment.sessionId !== ctx.sessionId) {
      return { ok: false, error: `No file "${ref}" was received in this chat` };
    }
    return checkFile(ref, {
      path: attachment.storagePath,
      mimeType: attachment.mimeType,
      name: name || attachment.name || basename(attachment.storagePath),
    });
  }

  // Resolve inside the workspace (blocks ../ traversal).
  let path: string;
  try {
    path = deps.workspace.validatePath(ctx.agentId, ref);
  } catch (err) {
    if (err instanceof WorkspaceError) return { ok: false, error: err.message };
    throw err;
  }
  const mimeType = mimeTypeForPath(ref);
  return checkFile(ref, {
    path,
    mimeType: mimeType ?? '',
    name: name || basename(ref),
  });
}

async function checkFile(
  ref: string,
  file: { path: string; mimeType: string; name: string },
): Promise<ChatFileResult> {
  let sizeBytes: number;
  try {
    const stats = await stat(file.path);
    if (!stats.isFile()) return { ok: false, error: `"${ref}" is not a file` };
    sizeBytes = stats.size;
  } catch {
    return { ok: false, error: `File not found: "${ref}"` };
  }
  if (sizeBytes > MAX_TOOL_OUTPUT_BYTES) {
    const limitMb = Math.floor(MAX_TOOL_OUTPUT_BYTES / (1024 * 1024));
    const sizeMb = (sizeBytes / (1024 * 1024)).toFixed(1);
    return {
      ok: false,
      error: `"${ref}" is ${sizeMb}MB — over the ${limitMb}MB limit for chat media. Compress or trim it, then try again.`,
    };
  }
  if (!kindForMimeType(file.mimeType)) {
    return {
      ok: false,
      error: `"${ref}" is not a supported media file. Supported: ${CHAT_FILE_FORMATS}.`,
    };
  }
  return { ok: true, file };
}
