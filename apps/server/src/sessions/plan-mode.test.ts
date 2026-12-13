import { describe, expect, it } from 'vitest';
import { buildPlanSpec, formatUiResponse } from '@aidyagent/shared-types';
import {
  SessionPlans,
  applyPlanPhase,
  isPlanModeTool,
  parsePlanProposal,
  planToWorkflowGraph,
  resolvePlanPhase,
} from './plan-mode.js';

const steps = [
  { key: 'read', title: 'Read the code' },
  { key: 'edit', title: 'Make the change', dependsOn: ['read'] },
  { key: 'docs', title: 'Update docs', dependsOn: ['read'] },
];

function proposed() {
  const r = parsePlanProposal({ title: 'T', summary: 'S', steps });
  if (!r.ok) throw new Error(r.error);
  return r.plan;
}

describe('plan mode tools', () => {
  it('allows only read-only tools while planning', () => {
    expect(isPlanModeTool('code_read')).toBe(true);
    expect(isPlanModeTool('plan_propose')).toBe(true);
    expect(isPlanModeTool('code_edit')).toBe(false);
    expect(isPlanModeTool('exec_run')).toBe(false);
    expect(isPlanModeTool('playwright::browser_snapshot')).toBe(true);
    expect(isPlanModeTool('playwright::browser_click')).toBe(false);
    expect(isPlanModeTool('github::create_issue')).toBe(false);
    expect(isPlanModeTool('browser_snapshot')).toBe(false);
  });

  it('offers the right plan tool for each phase', () => {
    const names = ['code_read', 'code_edit', 'plan_update_step'];
    expect(applyPlanPhase(names, 'planning')).toEqual([
      'code_read',
      'plan_propose',
    ]);
    expect(applyPlanPhase(names, 'running')).toEqual([
      'code_read',
      'code_edit',
      'plan_update_step',
    ]);
    expect(applyPlanPhase([...names, 'plan_propose'], undefined)).toEqual([
      'code_read',
      'code_edit',
    ]);
  });

  it('runs a plan here only while it has unfinished steps', () => {
    const plan = { ...proposed(), state: 'running_here' as const };
    expect(resolvePlanPhase(true, plan)).toBe('planning');
    expect(resolvePlanPhase(false, plan)).toBe('running');
    const finished = {
      ...plan,
      steps: plan.steps.map((s) => ({ ...s, status: 'done' as const })),
    };
    expect(resolvePlanPhase(false, finished)).toBeUndefined();
    expect(resolvePlanPhase(false, proposed())).toBeUndefined();
  });
});

describe('parsePlanProposal', () => {
  it('builds a pending plan', () => {
    const plan = proposed();
    expect(plan.state).toBe('proposed');
    expect(plan.steps.map((s) => s.status)).toEqual([
      'pending',
      'pending',
      'pending',
    ]);
    expect(plan.steps[1]?.dependsOn).toEqual(['read']);
  });

  it('refuses duplicate keys, unknown dependencies and cycles', () => {
    const dup = parsePlanProposal({
      title: 'T',
      summary: '',
      steps: [
        { key: 'a', title: 'A' },
        { key: 'a', title: 'B' },
      ],
    });
    expect(dup.ok).toBe(false);

    const missing = parsePlanProposal({
      title: 'T',
      summary: '',
      steps: [{ key: 'a', title: 'A', dependsOn: ['nope'] }],
    });
    expect(missing.ok).toBe(false);

    const cycle = parsePlanProposal({
      title: 'T',
      summary: '',
      steps: [
        { key: 'a', title: 'A', dependsOn: ['b'] },
        { key: 'b', title: 'B', dependsOn: ['a'] },
      ],
    });
    expect(cycle.ok).toBe(false);
  });

  it('refuses a plan without a title or steps, or a bad key', () => {
    expect(parsePlanProposal({ summary: '', steps }).ok).toBe(false);
    expect(parsePlanProposal({ title: 'T', steps: [] }).ok).toBe(false);
    expect(
      parsePlanProposal({ title: 'T', steps: [{ key: 'a b', title: 'A' }] }).ok,
    ).toBe(false);
  });
});

describe('planToWorkflowGraph', () => {
  it('turns dependencies into edges from the earlier step', () => {
    const graph = planToWorkflowGraph(proposed(), 'agent1');
    expect(graph.nodes.map((n) => n.key)).toEqual(['read', 'edit', 'docs']);
    expect(graph.nodes.every((n) => n.agentId === 'agent1')).toBe(true);
    expect(graph.edges).toEqual([
      { from: 'read', to: 'edit' },
      { from: 'read', to: 'docs' },
    ]);
  });
});

describe('SessionPlans', () => {
  it('updates steps only while the plan runs here', () => {
    const plans = new SessionPlans();
    const plan = proposed();
    plans.set('s1', plan);
    expect(plans.updateStep('s1', 'read', 'done').ok).toBe(false);

    plans.set('s1', { ...plan, state: 'running_here' });
    const r = plans.updateStep('s1', 'read', 'done');
    expect(r.ok && r.plan.steps[0]?.status).toBe('done');
    expect(plans.updateStep('s1', 'nope', 'done').ok).toBe(false);
  });

  it('rebuilds the plan and its approval from history', () => {
    const plan = proposed();
    const spec = buildPlanSpec(plan);
    const answer = formatUiResponse(spec, {
      uiId: spec.id,
      action: 'submit',
      values: { choice: 'run_here' },
    });
    const plans = new SessionPlans();
    plans.hydrate('s1', [
      { role: 'user', content: 'plan it' },
      {
        role: 'tool',
        content: JSON.stringify({ _type: 'INTERRUPT_UI', ui: spec, plan }),
      },
      { role: 'user', content: answer },
    ]);
    expect(plans.get('s1')?.state).toBe('running_here');
  });
});
