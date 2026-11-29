import type { BuiltinTool } from '@aidyagent/runtime';
import {
  AGENT_CHARACTER_ACCESSORIES,
  AGENT_CHARACTER_EYES,
  AGENT_CHARACTER_PRESETS,
  AGENT_CHARACTER_SHAPES,
  defaultCharacterFor,
  findCharacterPreset,
  type AgentIdentity,
} from '@aidyagent/shared-types';
import type { AgentRegistry } from '../../agents/registry.js';
import { IdentitySchema } from '../../agents/schema.js';
import { agentSetAppearanceMeta } from '../catalog.js';

/**
 * agent_set_appearance — the running agent changes its own 3D character
 * (and optionally its emoji). It can only ever touch the calling agent.
 */
export function createAgentSetAppearanceTool(
  agentRegistry: AgentRegistry,
): BuiltinTool {
  return {
    name: agentSetAppearanceMeta.name,
    description: agentSetAppearanceMeta.description,
    parameters: {
      type: 'object',
      properties: {
        preset: {
          type: 'string',
          enum: AGENT_CHARACTER_PRESETS.map((p) => p.id),
          description: `A ready-made look: ${AGENT_CHARACTER_PRESETS.map(
            (p) => p.name,
          ).join(', ')}. Other fields adjust it.`,
        },
        shape: { type: 'string', enum: [...AGENT_CHARACTER_SHAPES] },
        eyes: { type: 'string', enum: [...AGENT_CHARACTER_EYES] },
        accessory: { type: 'string', enum: [...AGENT_CHARACTER_ACCESSORIES] },
        bodyColor: {
          type: 'string',
          description: 'Body color as a 6-digit hex, e.g. "#34C759".',
        },
        emoji: {
          type: 'string',
          description: 'Emoji shown where the 3D character cannot be.',
        },
      },
    },

    async execute(args, ctx) {
      const agent = agentRegistry.getAgent(ctx.agentId);
      if (!agent) return { ok: false, error: 'Agent not found' };

      const presetId = args['preset'];
      const preset =
        typeof presetId === 'string'
          ? findCharacterPreset(presetId)
          : undefined;
      if (typeof presetId === 'string' && !preset) {
        return {
          ok: false,
          error: `Unknown preset "${presetId}". Use one of: ${AGENT_CHARACTER_PRESETS.map((p) => p.id).join(', ')}`,
        };
      }

      const current = agent.identity;
      const base =
        preset?.character ??
        current?.character ??
        defaultCharacterFor(agent.id, current?.accentColor);
      const pick = (key: string) =>
        typeof args[key] === 'string' ? { [key]: args[key] } : {};
      const emoji =
        typeof args['emoji'] === 'string' && args['emoji'].trim()
          ? args['emoji'].trim()
          : undefined;

      const candidate = {
        ...current,
        emoji: emoji ?? current?.emoji ?? '🤖',
        accentColor: current?.accentColor ?? base.bodyColor,
        character: {
          ...base,
          ...pick('shape'),
          ...pick('eyes'),
          ...pick('accessory'),
          ...pick('bodyColor'),
        },
      };
      const parsed = IdentitySchema.safeParse(candidate);
      if (!parsed.success) {
        return {
          ok: false,
          error: `Invalid appearance: ${parsed.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ')}`,
        };
      }

      agentRegistry.updateAgentIdentity(agent.id, parsed.data as AgentIdentity);
      const c = parsed.data.character;
      return {
        ok: true,
        content: c
          ? `Saved your look: ${preset ? `${preset.name} — ` : ''}${c.shape} body, ${c.eyes} eyes, ${c.accessory === 'none' ? 'no accessory' : c.accessory}, color ${c.bodyColor}. The user sees it now.`
          : 'Saved.',
      };
    },
  };
}
