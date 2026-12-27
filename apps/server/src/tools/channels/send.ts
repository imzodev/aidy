import type { BuiltinTool } from '@aidyagent/runtime';
import type { ChannelRegistry } from '../../channels';
import { formatToolError, requireString } from '../shared.js';
import { channelSendMeta } from '../catalog.js';
import { resolveChatFile, type ChatFileDeps } from '../media/chat-file.js';

/** Longest message sent in one call. */
const MAX_TEXT_CHARS = 4000;

/**
 * channel_send
 *
 * Sends a message on a connected channel outside a conversation: a
 * workflow telling the owner its daily summary, or reminding a customer
 * of tomorrow's appointment.
 */
export function createChannelSendTool(
  getChannels: () => ChannelRegistry | undefined,
  files: ChatFileDeps,
): BuiltinTool {
  return {
    name: channelSendMeta.name,
    description: channelSendMeta.description,
    parameters: {
      type: 'object',
      properties: {
        channelId: {
          type: 'string',
          description: 'Channel to send on (its id, e.g. "my-whatsapp").',
        },
        to: {
          type: 'string',
          description:
            'Who to send to. WhatsApp: a phone number with country code ' +
            '(e.g. "+52 155 1234 5678") or a chat id. Discord: a channel id.',
        },
        text: { type: 'string', description: 'The message.' },
        file: {
          type: 'string',
          description:
            'Optional file to send after the message: a path in the workspace (e.g. "quotes/ana.pdf"), or "attachment:<id>" for one received in this chat. Images, audio, video and PDF.',
        },
      },
      required: ['channelId', 'to', 'text'],
    },

    async execute(args, ctx) {
      for (const field of ['channelId', 'to', 'text']) {
        const error = requireString(args[field], field);
        if (error) return { ok: false, error };
      }
      const channelId = args['channelId'] as string;
      const to = args['to'] as string;
      const text = (args['text'] as string).slice(0, MAX_TEXT_CHARS);
      if (args['file'] !== undefined) {
        const error = requireString(args['file'], 'file');
        if (error) return { ok: false, error };
      }

      const registry = getChannels();
      const channel = registry?.get(channelId);
      if (!channel) {
        const ids = registry?.getAll().map((c) => c.id) ?? [];
        return {
          ok: false,
          error: `Channel "${channelId}" not found.${ids.length ? ` Available: ${ids.join(', ')}` : ' No channels are set up.'}`,
        };
      }
      if (!channel.send) {
        return {
          ok: false,
          error: `Channel "${channelId}" can't send messages on its own.`,
        };
      }
      const found =
        args['file'] === undefined
          ? undefined
          : await resolveChatFile(files, ctx, args['file'] as string);
      if (found && !found.ok) return found;
      if (found && !channel.sendFile) {
        return { ok: false, error: `"${channelId}" can't send files.` };
      }
      try {
        const sent = await channel.send(to, text);
        if (!sent) {
          return {
            ok: false,
            error: `Couldn't send on "${channelId}": it's ${channel.getStatus()}, or "${to}" can't be reached.`,
          };
        }
        if (found && !(await channel.sendFile?.(to, found.file))) {
          return {
            ok: false,
            error: `The message was sent to ${to}, but the file "${found.file.name}" couldn't be. Don't send the message again.`,
          };
        }
        return {
          ok: true,
          content: `Sent to ${to} on ${channelId}${found ? `, with "${found.file.name}"` : ''}.`,
        };
      } catch (err) {
        return formatToolError('Unexpected error sending message', err);
      }
    },
  };
}
