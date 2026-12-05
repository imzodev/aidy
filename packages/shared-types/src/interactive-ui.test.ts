import { describe, expect, it } from 'vitest';
import {
  APP_LIMITS,
  formatAppResponse,
  formatSaveAppRequest,
  formatUiResponse,
  parseAppInterrupt,
  parseAppSpec,
  parseUiInterrupt,
  parseUiSpec,
  parseUiWidget,
  supersededWidgets,
  UI_LIMITS,
} from './interactive-ui.js';

const form = {
  id: 'expense',
  title: 'New expense',
  root: {
    type: 'form',
    fields: [
      { name: 'amount', label: 'Amount', kind: 'number', required: true },
      { name: 'note', label: 'Note', kind: 'text' },
    ],
  },
};

describe('parseUiSpec', () => {
  it('accepts a valid form', () => {
    expect(parseUiSpec(form).ok).toBe(true);
  });

  it('rejects unknown node types', () => {
    const r = parseUiSpec({ id: 'x', root: { type: 'script', src: 'a.js' } });
    expect(r.ok).toBe(false);
  });

  it('rejects field names that are not identifiers', () => {
    const r = parseUiSpec({
      id: 'x',
      root: {
        type: 'form',
        fields: [{ name: '__proto__!', label: 'x', kind: 'text' }],
      },
    });
    expect(r.ok).toBe(false);
  });

  it('caps nesting depth', () => {
    let node: unknown = { type: 'text', text: 'leaf' };
    for (let i = 0; i < UI_LIMITS.maxDepth + 1; i++) {
      node = { type: 'stack', children: [node] };
    }
    const r = parseUiSpec({ id: 'deep', root: node });
    expect(r.ok).toBe(false);
  });

  it('caps node count', () => {
    const children = Array.from({ length: UI_LIMITS.maxNodes + 1 }, () => ({
      type: 'text',
      text: 'a',
    }));
    const r = parseUiSpec({ id: 'wide', root: { type: 'stack', children } });
    expect(r.ok).toBe(false);
  });
});

describe('formatUiResponse', () => {
  it('lists submitted values for the agent', () => {
    const parsed = parseUiSpec(form);
    if (!parsed.ok) throw new Error(parsed.error);
    const text = formatUiResponse(parsed.spec, {
      uiId: 'expense',
      action: 'submit',
      values: { amount: 42, note: 'taxi' },
    });
    expect(text).toContain('Submitted "New expense"');
    expect(text).toContain('- amount: 42');
    expect(text).toContain('- note: taxi');
  });

  it('reports rejection with the comment', () => {
    const parsed = parseUiSpec({ id: 'ok', root: { type: 'approval' } });
    if (!parsed.ok) throw new Error(parsed.error);
    const text = formatUiResponse(parsed.spec, {
      uiId: 'ok',
      action: 'reject',
      comment: 'too risky',
    });
    expect(text).toContain('Rejected');
    expect(text).toContain('Comment: too risky');
  });
});

describe('parseUiInterrupt', () => {
  it('round-trips a persisted tool message', () => {
    const content = JSON.stringify({
      _type: 'INTERRUPT_UI',
      status: 'awaiting_user_input',
      ui: form,
    });
    expect(parseUiInterrupt(content)?.id).toBe('expense');
  });

  it('ignores other tool messages', () => {
    expect(parseUiInterrupt('{"_type":"INTERRUPT_CHOICES"}')).toBeUndefined();
    expect(parseUiInterrupt('not json INTERRUPT_UI')).toBeUndefined();
  });
});

describe('live widgets', () => {
  const widget = (type: string, id: string, value: string) =>
    JSON.stringify({
      _type: type,
      ui: { id, root: { type: 'stat', label: 'Sales', value } },
    });

  it('parses widget and update messages', () => {
    expect(parseUiWidget(widget('UI_WIDGET', 'kpi', '1'))?.kind).toBe('widget');
    expect(parseUiWidget(widget('UI_UPDATE', 'kpi', '2'))?.kind).toBe('update');
    expect(parseUiWidget('{"_type":"INTERRUPT_UI"}')).toBeUndefined();
  });

  it('marks only older versions of the same id as superseded', () => {
    const contents = [
      widget('UI_WIDGET', 'kpi', '1'),
      'plain text',
      widget('UI_WIDGET', 'other', '9'),
      widget('UI_UPDATE', 'kpi', '2'),
    ];
    expect([...supersededWidgets(contents)]).toEqual([0]);
  });
});

describe('apps', () => {
  const app = { id: 'planner', title: 'Planner', html: '<b>hi</b>' };

  it('validates and bounds the html', () => {
    expect(parseAppSpec(app).ok).toBe(true);
    expect(parseAppSpec({ ...app, html: '' }).ok).toBe(false);
    expect(
      parseAppSpec({ ...app, html: 'x'.repeat(APP_LIMITS.maxHtml + 1) }).ok,
    ).toBe(false);
    expect(parseAppSpec({ ...app, height: 5000 }).ok).toBe(false);
  });

  it('round-trips a persisted message', () => {
    const content = JSON.stringify({ _type: 'INTERRUPT_APP', app });
    expect(parseAppInterrupt(content)?.id).toBe('planner');
    expect(parseAppInterrupt('{"_type":"INTERRUPT_UI"}')).toBeUndefined();
  });

  it('formats and truncates what the app submitted', () => {
    expect(formatAppResponse(app, { seats: 4 })).toContain('{"seats":4}');
    const big = formatAppResponse(
      app,
      'y'.repeat(APP_LIMITS.maxSubmitChars * 2),
    );
    expect(big).toContain('(truncated)');
  });
});

describe('formatSaveAppRequest', () => {
  it('names the app and points the agent at addon_create', () => {
    const text = formatSaveAppRequest({ id: 'planner', html: '<b/>' });
    expect(text).toContain('app:planner');
    expect(text).toContain('addon_create');
    expect(text).toContain('sdk.storage');
  });
});
