import type { BuiltinTool } from '@aidyagent/runtime';
import { parseUiSpec } from '@aidyagent/shared-types';
import { renderUiMeta } from './catalog.js';

/**
 * render_ui native tool.
 *
 * Validates the model-authored spec, then returns an INTERRUPT_UI sentinel
 * (or a UI_WIDGET result when live: true).
 * The agentic loop in SessionMessageService turns it into a choices event
 * carrying the spec and pauses the run until the user answers — the same
 * path present_choices uses.
 */
export const renderUiTool: BuiltinTool = {
  name: renderUiMeta.name,
  description: renderUiMeta.description,
  parameters: {
    type: 'object',
    properties: {
      id: {
        type: 'string',
        description: 'Short slug identifying this UI, e.g. "expense-form".',
      },
      title: { type: 'string', description: 'Optional heading.' },
      live: {
        type: 'boolean',
        description:
          'true = show as a read-only widget and keep going (no waiting). Update it later with update_ui.',
      },
      root: {
        type: 'object',
        description:
          'Root node. Node types: text{text,tone?}, stat{label,value,hint?}, ' +
          'form{fields[{name,label,kind:text|textarea|number|select|switch|date,options?,required?,default?}],submitLabel?}, ' +
          'approval{summary?,approveLabel?,rejectLabel?,allowComment?}, ' +
          'table{columns[{key,label}],rows[],selectable?,submitLabel?}, ' +
          'chart{kind:bar|line,points[{label,value}]}, stack{children[]} (max depth 4).',
      },
    },
    required: ['id', 'root'],
  },

  async execute(args: Record<string, unknown>, _ctx: { agentId: string }) {
    const { live: _live, ...specArgs } = args;
    const parsed = parseUiSpec(specArgs);
    if (!parsed.ok) {
      return {
        ok: false,
        error: `Invalid UI spec — ${parsed.error}. Fix it and call render_ui again.`,
      };
    }
    // A live widget is display-only, so the run keeps going instead of pausing.
    const type = args.live === true ? 'UI_WIDGET' : 'INTERRUPT_UI';
    return {
      ok: true,
      content: JSON.stringify({ _type: type, ui: parsed.spec }),
    };
  },
};
