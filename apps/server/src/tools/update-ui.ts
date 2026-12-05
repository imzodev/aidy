import type { BuiltinTool } from '@aidyagent/runtime';
import { parseUiSpec } from '@aidyagent/shared-types';
import { updateUiMeta } from './catalog.js';

/**
 * update_ui native tool.
 *
 * Replaces a live widget previously shown with render_ui (live: true). The
 * result is persisted as a tool message; the web app draws only the newest
 * message for each widget id, so the widget appears to update in place.
 */
export const updateUiTool: BuiltinTool = {
  name: updateUiMeta.name,
  description: updateUiMeta.description,
  parameters: {
    type: 'object',
    properties: {
      id: {
        type: 'string',
        description: 'The id of the widget to replace.',
      },
      title: { type: 'string', description: 'Optional heading.' },
      root: {
        type: 'object',
        description:
          'The new root node, same node types as render_ui. It replaces the whole widget.',
      },
    },
    required: ['id', 'root'],
  },

  async execute(args: Record<string, unknown>, _ctx: { agentId: string }) {
    const parsed = parseUiSpec(args);
    if (!parsed.ok) {
      return {
        ok: false,
        error: `Invalid UI spec — ${parsed.error}. Fix it and call update_ui again.`,
      };
    }
    return {
      ok: true,
      content: JSON.stringify({ _type: 'UI_UPDATE', ui: parsed.spec }),
    };
  },
};
