/**
 * Plan mode: in a chat, the agent first explores with read-only tools and
 * proposes a plan; the person approves it on a card and picks where it runs
 * (here in the chat, or as a task the workflow engine runs).
 *
 * Like the tool approval card, the answer is an ordinary user message, which
 * the model cannot write, so the server can trust it.
 */
import type { UiSpec } from './interactive-ui.js';

export const PLAN_STEP_STATUSES = [
  'pending',
  'in_progress',
  'done',
  'skipped',
] as const;
export type PlanStepStatus = (typeof PLAN_STEP_STATUSES)[number];

export type PlanStep = {
  key: string;
  title: string;
  detail?: string;
  /** Keys of the steps that must finish first. */
  dependsOn: string[];
  status: PlanStepStatus;
};

/**
 * - `proposed`: waiting for the person's answer.
 * - `running_here`: approved; the agent works through it in the chat.
 * - `running_as_task`: approved and handed to a task (`taskId`).
 */
export type PlanState = 'proposed' | 'running_here' | 'running_as_task';

/**
 * Where a chat run stands with plan mode: `planning` (read-only, ends in a
 * proposal) or `running` (carrying out an approved plan here).
 */
export type PlanPhase = 'planning' | 'running';

export type ProposedPlan = {
  id: string;
  title: string;
  summary: string;
  steps: PlanStep[];
  state: PlanState;
  taskId?: string;
};

export const PLAN_LIMITS = {
  maxSteps: 20,
  maxTitle: 120,
  maxDetail: 1000,
  maxSummary: 2000,
} as const;

/** Id prefix of the approval card; the rest is the plan id. */
export const PLAN_UI_PREFIX = 'plan-';
/** Id prefix of the in-chat checklist widget; the rest is the plan id. */
export const PLAN_PROGRESS_UI_PREFIX = 'plan-progress-';

export const PLAN_ACTIONS = ['run_here', 'run_as_task', 'revise'] as const;
export type PlanAction = (typeof PLAN_ACTIONS)[number];

export type PlanAnswer = {
  planId: string;
  action: PlanAction;
  feedback?: string;
};

export type PlanProposeArgs = {
  title: string;
  summary: string;
  steps: Array<{
    key: string;
    title: string;
    detail?: string;
    dependsOn?: string[];
  }>;
};

/** A checked plan, or why it was refused. */
export type PlanResult =
  | { ok: true; plan: ProposedPlan }
  | { ok: false; error: string };

/** Props of the composer's plan mode switch. */
export type PlanModeToggleProps = {
  on: boolean;
  onToggle: () => void;
  /** `icon` = compact, for the mobile composer. */
  variant?: 'label' | 'icon';
  disabled?: boolean;
};

/** Outcome of handing an approved plan to a task. */
export type PlanTaskStart =
  | { ok: true; taskId: string }
  | { ok: false; error: string };

/** What a chat run does about plan mode: its phase and standing prompt. */
export type PlanRunSetup = { phase?: PlanPhase; prompt?: string };

export type PlanUpdateStepArgs = {
  key: string;
  status: PlanStepStatus;
};

/**
 * Reads the plan card's answer back out of a user message produced by
 * `formatUiResponse`, e.g.
 * `Submitted "Plan: …" (ui:plan-abc).\n- choice: run_here`.
 */
export function parsePlanResponse(content: string): PlanAnswer | undefined {
  const match =
    /^Submitted "[^\n]*" \(ui:plan-(?!progress-)([A-Za-z0-9_-]+)\)\.\n- choice: (run_here|run_as_task|revise)(?:\nComment: ([\s\S]*))?$/.exec(
      content.trim(),
    );
  if (!match) return undefined;
  const feedback = match[3]?.trim();
  return {
    planId: match[1] ?? '',
    action: match[2] as PlanAction,
    ...(feedback ? { feedback } : {}),
  };
}

/** The approval card for a proposed plan. */
export function buildPlanSpec(plan: ProposedPlan): UiSpec {
  return {
    id: `${PLAN_UI_PREFIX}${plan.id}`,
    title: `Plan: ${plan.title}`.slice(0, 120),
    root: {
      type: 'plan',
      summary: plan.summary,
      steps: plan.steps.map((s) => ({
        key: s.key,
        title: s.title,
        ...(s.detail ? { detail: s.detail } : {}),
        after: s.dependsOn,
      })),
    },
  };
}

/** The live checklist shown while a plan runs in the chat. */
export function buildPlanProgressSpec(plan: ProposedPlan): UiSpec {
  return {
    id: `${PLAN_PROGRESS_UI_PREFIX}${plan.id}`,
    title: plan.title.slice(0, 120),
    root: {
      type: 'checklist',
      items: plan.steps.map((s) => ({ label: s.title, status: s.status })),
    },
  };
}

/**
 * Reads the plan stored next to the card spec in a persisted plan_propose or
 * plan_update_step tool message.
 */
export function parsePlanToolMessage(
  content: string,
): ProposedPlan | undefined {
  if (!content.includes('"plan"')) return undefined;
  try {
    const data: unknown = JSON.parse(content);
    if (typeof data !== 'object' || data === null) return undefined;
    const plan = (data as { plan?: unknown }).plan;
    if (typeof plan !== 'object' || plan === null) return undefined;
    const p = plan as Partial<ProposedPlan>;
    if (
      typeof p.id !== 'string' ||
      typeof p.title !== 'string' ||
      !Array.isArray(p.steps)
    ) {
      return undefined;
    }
    return plan as ProposedPlan;
  } catch {
    return undefined;
  }
}
