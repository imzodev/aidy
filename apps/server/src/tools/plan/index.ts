import type { BuiltinTool } from '@aidyagent/runtime';
import { buildPlanProgressSpec, buildPlanSpec } from '@aidyagent/shared-types';
import { planProposeMeta, planUpdateStepMeta } from '../catalog.js';
import {
  isPlanStepStatus,
  parsePlanProposal,
  type SessionPlans,
} from '../../sessions/plan-mode.js';

/**
 * plan_propose: checks the plan, keeps it for the chat and shows the approval
 * card. The INTERRUPT_UI result pauses the run like any other card; the plan
 * travels with it so the chat history alone can restore it after a restart.
 */
export function createPlanProposeTool(
  getPlans: () => SessionPlans | undefined,
): BuiltinTool {
  return {
    name: planProposeMeta.name,
    description: planProposeMeta.description,
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short name of the plan.' },
        summary: {
          type: 'string',
          description: 'What you found and the approach, in a few sentences.',
        },
        steps: {
          type: 'array',
          description: 'The steps, in the order you would do them.',
          items: {
            type: 'object',
            properties: {
              key: {
                type: 'string',
                description: 'Short slug, e.g. "tests" or "step-2".',
              },
              title: { type: 'string' },
              detail: {
                type: 'string',
                description: 'Files, commands or checks involved.',
              },
              dependsOn: {
                type: 'array',
                items: { type: 'string' },
                description: 'Keys of the steps that must finish first.',
              },
            },
            required: ['key', 'title'],
          },
        },
      },
      required: ['title', 'summary', 'steps'],
    },

    async execute(args, ctx) {
      const plans = getPlans();
      if (!plans || !ctx.sessionId) {
        return { ok: false, error: 'plan_propose only works inside a chat.' };
      }
      const parsed = parsePlanProposal(args);
      if (!parsed.ok) {
        return {
          ok: false,
          error: `The plan was not shown: ${parsed.error}. Fix it and call plan_propose again.`,
        };
      }
      plans.set(ctx.sessionId, parsed.plan);
      return {
        ok: true,
        content: JSON.stringify({
          _type: 'INTERRUPT_UI',
          ui: buildPlanSpec(parsed.plan),
          plan: parsed.plan,
        }),
      };
    },
  };
}

/**
 * plan_update_step: marks progress on the plan running in this chat and
 * redraws its checklist (a live widget, newest version wins).
 */
export function createPlanUpdateStepTool(
  getPlans: () => SessionPlans | undefined,
): BuiltinTool {
  return {
    name: planUpdateStepMeta.name,
    description: planUpdateStepMeta.description,
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'The step key from the plan.' },
        status: {
          type: 'string',
          enum: ['in_progress', 'done', 'skipped', 'pending'],
        },
      },
      required: ['key', 'status'],
    },

    async execute(args, ctx) {
      const plans = getPlans();
      if (!plans || !ctx.sessionId) {
        return {
          ok: false,
          error: 'plan_update_step only works inside a chat.',
        };
      }
      if (typeof args.key !== 'string' || !isPlanStepStatus(args.status)) {
        return {
          ok: false,
          error:
            'Pass key (a step key) and status (in_progress, done, skipped or pending).',
        };
      }
      const result = plans.updateStep(ctx.sessionId, args.key, args.status);
      if (!result.ok) return result;
      return {
        ok: true,
        content: JSON.stringify({
          _type: 'UI_WIDGET',
          ui: buildPlanProgressSpec(result.plan),
          plan: result.plan,
        }),
      };
    },
  };
}

export function createPlanTools(
  getPlans: () => SessionPlans | undefined,
): BuiltinTool[] {
  return [createPlanProposeTool(getPlans), createPlanUpdateStepTool(getPlans)];
}
