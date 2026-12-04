import type { BuiltinTool } from '@aidyagent/runtime';
import { parseAppSpec } from '@aidyagent/shared-types';
import { renderAppMeta } from './catalog.js';

/**
 * render_app native tool.
 *
 * Returns an INTERRUPT_APP sentinel; the agentic loop pauses the run and the
 * web app hosts the HTML in a network-less sandboxed frame. The app can only
 * hand data back through aidy.submit().
 */
export const renderAppTool: BuiltinTool = {
  name: renderAppMeta.name,
  description: renderAppMeta.description,
  parameters: {
    type: 'object',
    properties: {
      id: {
        type: 'string',
        description: 'Short slug identifying this app, e.g. "seating-planner".',
      },
      title: { type: 'string', description: 'Optional heading.' },
      html: {
        type: 'string',
        description:
          'A self-contained HTML fragment with inline <style> and <script>. No network, no external files. ' +
          'Call aidy.submit(data) with JSON-serializable data when the user is done.',
      },
      height: {
        type: 'number',
        description: 'Frame height in px (120-800, default 360).',
      },
    },
    required: ['id', 'html'],
  },

  async execute(args: Record<string, unknown>, _ctx: { agentId: string }) {
    const parsed = parseAppSpec(args);
    if (!parsed.ok) {
      return {
        ok: false,
        error: `Invalid app — ${parsed.error}. Fix it and call render_app again.`,
      };
    }
    return {
      ok: true,
      content: JSON.stringify({ _type: 'INTERRUPT_APP', app: parsed.spec }),
    };
  },
};
