import { describe, expect, it } from 'vitest';
import {
  buildPlanProgressSpec,
  buildPlanSpec,
  parsePlanResponse,
  parsePlanToolMessage,
  type ProposedPlan,
} from './plan-mode.js';
import { formatUiResponse, parseUiSpec } from './interactive-ui.js';

const plan: ProposedPlan = {
  id: 'abc123',
  title: 'Add a flag',
  summary: 'Read the config, then add it.',
  steps: [
    { key: 'read', title: 'Read config', dependsOn: [], status: 'pending' },
    {
      key: 'edit',
      title: 'Add the flag',
      detail: 'config.ts',
      dependsOn: ['read'],
      status: 'pending',
    },
  ],
  state: 'proposed',
};

describe('plan cards', () => {
  it('builds specs that pass the UI spec checks', () => {
    expect(parseUiSpec(buildPlanSpec(plan)).ok).toBe(true);
    expect(parseUiSpec(buildPlanProgressSpec(plan)).ok).toBe(true);
    expect(buildPlanSpec(plan).id).toBe('plan-abc123');
    expect(buildPlanProgressSpec(plan).id).toBe('plan-progress-abc123');
  });

  it('reads the answer back out of the formatted card response', () => {
    const spec = buildPlanSpec(plan);
    const msg = formatUiResponse(spec, {
      uiId: spec.id,
      action: 'submit',
      values: { choice: 'run_as_task' },
    });
    expect(parsePlanResponse(msg)).toEqual({
      planId: 'abc123',
      action: 'run_as_task',
    });
  });

  it('keeps the feedback of "Keep planning"', () => {
    const spec = buildPlanSpec(plan);
    const msg = formatUiResponse(spec, {
      uiId: spec.id,
      action: 'submit',
      values: { choice: 'revise' },
      comment: 'Also update the docs',
    });
    expect(parsePlanResponse(msg)).toEqual({
      planId: 'abc123',
      action: 'revise',
      feedback: 'Also update the docs',
    });
  });

  it('ignores anything that is not a plan card answer', () => {
    expect(parsePlanResponse('please run_here')).toBeUndefined();
    expect(
      parsePlanResponse(
        'Submitted "x" (ui:plan-progress-abc123).\n- choice: run_here',
      ),
    ).toBeUndefined();
    expect(
      parsePlanResponse('Submitted "x" (ui:plan-abc).\n- choice: delete_all'),
    ).toBeUndefined();
  });

  it('reads the plan stored in a tool message', () => {
    const content = JSON.stringify({ _type: 'INTERRUPT_UI', ui: {}, plan });
    expect(parsePlanToolMessage(content)).toEqual(plan);
    expect(parsePlanToolMessage('{"_type":"UI_WIDGET"}')).toBeUndefined();
    expect(parsePlanToolMessage('not json "plan"')).toBeUndefined();
  });
});
