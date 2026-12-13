import { randomUUID } from 'node:crypto';
import {
  PLAN_LIMITS,
  PLAN_STEP_STATUSES,
  parsePlanResponse,
  parsePlanToolMessage,
  type PlanPhase,
  type PlanResult,
  type PlanStepStatus,
  type ProposedPlan,
} from '@aidyagent/shared-types';
import {
  validateWorkflowGraph,
  type WorkflowGraph,
} from '@aidyagent/workflow-templates';
import type { ToolDefinition } from '@aidyagent/runtime';
import { READ_ONLY_BUILTIN_TOOLS } from '../tools/catalog.js';

export const PLAN_PROPOSE_TOOL = 'plan_propose';
export const PLAN_UPDATE_STEP_TOOL = 'plan_update_step';

/** Tools that only show a card; safe while planning. */
const PLAN_MODE_UI_TOOLS = new Set(['present_choices', PLAN_PROPOSE_TOOL]);

/** Browser tools that only look at a page. */
const BROWSER_READ_TOOLS = new Set([
  'browser_navigate',
  'browser_navigate_back',
  'browser_snapshot',
  'browser_take_screenshot',
  'browser_tabs',
  'browser_console_messages',
  'browser_network_requests',
  'browser_wait_for',
]);

/**
 * Whether a tool may run while planning. An allowlist on purpose: a tool we
 * have not classified (a new built-in, any MCP tool) stays out until someone
 * decides it only reads.
 */
export function isPlanModeTool(name: string): boolean {
  if (READ_ONLY_BUILTIN_TOOLS.has(name) || PLAN_MODE_UI_TOOLS.has(name)) {
    return true;
  }
  const bare = name.includes('::') ? name.slice(name.indexOf('::') + 2) : name;
  return name.includes('::') && BROWSER_READ_TOOLS.has(bare);
}

export function filterPlanModeTools<T extends Pick<ToolDefinition, 'name'>>(
  tools: T[],
): T[] {
  return tools.filter((t) => isPlanModeTool(t.name));
}

/**
 * The built-in tool names to offer for a run: read-only plus plan_propose
 * while planning, plan_update_step while a plan runs here, and neither
 * plan tool otherwise.
 */
export function applyPlanPhase(
  names: readonly string[],
  phase: PlanPhase | undefined,
): string[] {
  if (phase === 'planning') {
    return [...new Set([...names, PLAN_PROPOSE_TOOL])].filter(isPlanModeTool);
  }
  const base = names.filter(
    (n) => n !== PLAN_PROPOSE_TOOL && n !== PLAN_UPDATE_STEP_TOOL,
  );
  return phase === 'running' ? [...base, PLAN_UPDATE_STEP_TOOL] : base;
}

/** Plan phase of a run: planning wins over a plan already running here. */
export function resolvePlanPhase(
  planModeRequested: boolean,
  plan: ProposedPlan | undefined,
): PlanPhase | undefined {
  if (planModeRequested) return 'planning';
  const unfinished = plan?.steps.some(
    (s) => s.status === 'pending' || s.status === 'in_progress',
  );
  return plan?.state === 'running_here' && unfinished ? 'running' : undefined;
}

export const PLAN_MODE_REFUSAL =
  'Plan mode is on, so only read-only tools can run. Keep exploring, then call plan_propose with your plan.';

/** Standing rules while the person has plan mode switched on. */
export const PLAN_MODE_PROMPT = [
  '[PLAN_MODE]',
  'The person switched on plan mode. Do not change anything yet: no edits, no commands, no messages.',
  'Explore with the read-only tools you have until you understand the task, then call plan_propose once with a concrete plan.',
  'Keep steps small and checkable. Use dependsOn only for real ordering; steps without one can run side by side.',
  'If something is unclear, ask with present_choices before proposing.',
  '[/PLAN_MODE]',
].join('\n');

/** What the agent is told while the approved plan runs in this chat. */
export function buildRunningPlanPrompt(plan: ProposedPlan): string {
  const lines = plan.steps.map((s) => {
    const after = s.dependsOn.length
      ? ` (after ${s.dependsOn.join(', ')})`
      : '';
    return `- [${s.status}] ${s.key}: ${s.title}${after}`;
  });
  return [
    '[APPROVED_PLAN]',
    `The person approved the plan "${plan.title}". Carry it out now, in order.`,
    'Call plan_update_step with in_progress when you start a step and done (or skipped) when it is finished.',
    'Steps that do not depend on each other can be handed to agents_parallel.',
    ...lines,
    '[/APPROVED_PLAN]',
  ].join('\n');
}

/** What the agent is told after the plan was handed to a task. */
export function buildTaskPlanPrompt(plan: ProposedPlan): string {
  return [
    '[PLAN_SENT_TO_TASK]',
    `The person sent the plan "${plan.title}" to run as a task (id ${plan.taskId ?? 'unknown'}), which has started.`,
    'Do not do the steps here. Tell the person in one or two sentences that it is running and that they can follow it on the Tasks page.',
    '[/PLAN_SENT_TO_TASK]',
  ].join('\n');
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Checks model-written plan_propose arguments and builds the plan. */
export function parsePlanProposal(args: Record<string, unknown>): PlanResult {
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  const summary = typeof args.summary === 'string' ? args.summary.trim() : '';
  if (!title) return { ok: false, error: 'title is required' };
  if (!Array.isArray(args.steps) || args.steps.length === 0) {
    return { ok: false, error: 'steps must be a non-empty array' };
  }
  if (args.steps.length > PLAN_LIMITS.maxSteps) {
    return {
      ok: false,
      error: `too many steps (max ${PLAN_LIMITS.maxSteps}); merge some`,
    };
  }
  const steps: ProposedPlan['steps'] = [];
  for (const [i, raw] of args.steps.entries()) {
    if (!isRecord(raw))
      return { ok: false, error: `steps[${i}] must be an object` };
    const key = typeof raw.key === 'string' ? raw.key.trim() : '';
    const stepTitle = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(key)) {
      return {
        ok: false,
        error: `steps[${i}].key must be a short slug (letters, digits, - or _)`,
      };
    }
    if (!stepTitle)
      return { ok: false, error: `steps[${i}].title is required` };
    const dependsOn = Array.isArray(raw.dependsOn)
      ? raw.dependsOn.filter((d): d is string => typeof d === 'string')
      : [];
    const detail =
      typeof raw.detail === 'string' && raw.detail.trim()
        ? raw.detail.trim().slice(0, PLAN_LIMITS.maxDetail)
        : undefined;
    steps.push({
      key,
      title: stepTitle.slice(0, PLAN_LIMITS.maxTitle),
      ...(detail ? { detail } : {}),
      dependsOn,
      status: 'pending',
    });
  }
  const plan: ProposedPlan = {
    id: randomUUID().replace(/-/g, '').slice(0, 16),
    title: title.slice(0, PLAN_LIMITS.maxTitle),
    summary: summary.slice(0, PLAN_LIMITS.maxSummary),
    steps,
    state: 'proposed',
  };
  // Same rules a workflow must meet (unique keys, known dependencies, no
  // cycles), so "run as a task" never fails on a plan the card accepted.
  const check = validateWorkflowGraph(planToWorkflowGraph(plan), {
    allowEmpty: false,
  });
  if (!check.ok) {
    return {
      ok: false,
      error: check.errors.map((e) => e.message).join('; '),
    };
  }
  return { ok: true, plan };
}

/** The plan as a workflow graph: one node per step, an edge per dependency. */
export function planToWorkflowGraph(
  plan: ProposedPlan,
  agentId?: string,
): WorkflowGraph {
  return {
    nodes: plan.steps.map((s) => ({
      key: s.key,
      title: s.title,
      description: s.detail ?? s.title,
      ...(agentId ? { agentId } : {}),
    })),
    edges: plan.steps.flatMap((s) =>
      s.dependsOn.map((dep) => ({ from: dep, to: s.key })),
    ),
  };
}

export function isPlanStepStatus(value: unknown): value is PlanStepStatus {
  return (
    typeof value === 'string' &&
    (PLAN_STEP_STATUSES as readonly string[]).includes(value)
  );
}

/**
 * The latest plan of each chat. Kept in memory and rebuilt from the chat's
 * tool messages (each plan message carries the whole plan) after a restart.
 */
export class SessionPlans {
  private readonly plans = new Map<string, ProposedPlan>();

  get(sessionId: string): ProposedPlan | undefined {
    return this.plans.get(sessionId);
  }

  set(sessionId: string, plan: ProposedPlan): void {
    this.plans.set(sessionId, plan);
  }

  delete(sessionId: string): void {
    this.plans.delete(sessionId);
  }

  /**
   * Rebuilds the chat's plan from its history when none is held (after a
   * restart): the newest plan message, moved on by any later answer.
   */
  hydrate(
    sessionId: string,
    rows: readonly { role: string; content: string }[],
  ): void {
    if (this.plans.has(sessionId)) return;
    let plan: ProposedPlan | undefined;
    for (const row of rows) {
      if (row.role === 'tool') {
        plan = parsePlanToolMessage(row.content) ?? plan;
      } else if (row.role === 'user' && plan?.state === 'proposed') {
        const answer = parsePlanResponse(row.content);
        if (answer?.planId === plan.id && answer.action !== 'revise') {
          plan = {
            ...plan,
            state:
              answer.action === 'run_here' ? 'running_here' : 'running_as_task',
          };
        }
      }
    }
    if (plan) this.plans.set(sessionId, plan);
  }

  /** Sets one step's status; returns the updated plan or an error. */
  updateStep(
    sessionId: string,
    key: string,
    status: PlanStepStatus,
  ): PlanResult {
    const plan = this.plans.get(sessionId);
    if (!plan || plan.state !== 'running_here') {
      return {
        ok: false,
        error: 'No approved plan is running in this chat.',
      };
    }
    if (!plan.steps.some((s) => s.key === key)) {
      return {
        ok: false,
        error: `Unknown step "${key}". Steps: ${plan.steps.map((s) => s.key).join(', ')}`,
      };
    }
    const updated: ProposedPlan = {
      ...plan,
      steps: plan.steps.map((s) => (s.key === key ? { ...s, status } : s)),
    };
    this.plans.set(sessionId, updated);
    return { ok: true, plan: updated };
  }
}
