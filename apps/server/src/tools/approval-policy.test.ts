import { describe, expect, it } from 'vitest';
import {
  formatUiResponse,
  parseToolApprovalResponse,
  resolveToolApproval,
  parseUiSpec,
} from '@aidyagent/shared-types';
import {
  ApprovalGrants,
  buildApprovalSpec,
  classifyToolCall,
  stableArgsKey,
} from './approval-policy.js';

describe('classifyToolCall', () => {
  it('holds risky native tools per call', () => {
    expect(classifyToolCall('exec_run')).toEqual({
      mode: 'ask',
      scope: 'call',
    });
    expect(classifyToolCall('workspace_delete').mode).toBe('ask');
  });
  it('asks for browser interaction but not for reading a page', () => {
    expect(classifyToolCall('playwright::browser_click')).toEqual({
      mode: 'ask',
      scope: 'browser',
    });
    expect(classifyToolCall('playwright::browser_evaluate')).toEqual({
      mode: 'ask',
      scope: 'call',
    });
    expect(classifyToolCall('playwright::browser_snapshot').mode).toBe('allow');
    expect(classifyToolCall('playwright::browser_navigate').mode).toBe('allow');
  });
  it('leaves other tools alone', () => {
    expect(classifyToolCall('workspace_read').mode).toBe('allow');
    expect(classifyToolCall('github::list_issues').mode).toBe('allow');
  });
});

describe('ApprovalGrants', () => {
  it('approves a call once, for the same arguments only', () => {
    const g = new ApprovalGrants();
    const grant = g.request('s1', 'a1', 'exec_run', { b: 1, a: 2 }, 'call');
    expect(g.consume('s1', 'exec_run', { a: 2, b: 1 }, 'call')).toBe(false);
    g.resolve('s1', grant.id, true);
    expect(g.consume('s1', 'exec_run', { a: 3, b: 1 }, 'call')).toBe(false);
    expect(g.consume('s1', 'exec_run', { a: 2, b: 1 }, 'call')).toBe(true);
    expect(g.consume('s1', 'exec_run', { a: 2, b: 1 }, 'call')).toBe(false);
  });
  it('ignores approvals from another session and denials', () => {
    const g = new ApprovalGrants();
    const grant = g.request('s1', 'a1', 'exec_run', {}, 'call');
    g.resolve('s2', grant.id, true);
    expect(g.consume('s1', 'exec_run', {}, 'call')).toBe(false);
    g.resolve('s1', grant.id, false);
    g.resolve('s1', grant.id, true);
    expect(g.consume('s1', 'exec_run', {}, 'call')).toBe(false);
  });
  it('opens a browser window that expires', () => {
    let t = 1000;
    const g = new ApprovalGrants(() => t);
    const grant = g.request('s1', 'a1', 'p::browser_click', {}, 'browser');
    expect(g.consume('s1', 'p::browser_click', {}, 'browser')).toBe(false);
    g.resolve('s1', grant.id, true);
    expect(g.consume('s1', 'p::browser_type', { x: 1 }, 'browser')).toBe(true);
    expect(g.consume('s2', 'p::browser_type', {}, 'browser')).toBe(false);
    t += 11 * 60 * 1000;
    expect(g.consume('s1', 'p::browser_type', {}, 'browser')).toBe(false);
  });
  it('expires unanswered requests', () => {
    let t = 0;
    const g = new ApprovalGrants(() => t);
    const grant = g.request('s1', 'a1', 'exec_run', {}, 'call');
    t += 16 * 60 * 1000;
    g.resolve('s1', grant.id, true);
    expect(g.consume('s1', 'exec_run', {}, 'call')).toBe(false);
  });
});

describe('approval card round trip', () => {
  it('builds a valid spec whose answer parses back to the grant', () => {
    const g = new ApprovalGrants();
    const args = { command: 'ls "quoted"' };
    const grant = g.request('s1', 'a1', 'exec_run', args, 'call');
    const spec = buildApprovalSpec(grant, 'exec_run', args);
    const parsed = parseUiSpec(spec);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const approved = formatUiResponse(parsed.spec, {
      uiId: parsed.spec.id,
      action: 'approve',
    });
    expect(parseToolApprovalResponse(approved)).toEqual({
      grantId: grant.id,
      approved: true,
    });
    const rejected = formatUiResponse(parsed.spec, {
      uiId: parsed.spec.id,
      action: 'reject',
    });
    expect(parseToolApprovalResponse(rejected)?.approved).toBe(false);
    expect(parseToolApprovalResponse('sure, go ahead')).toBeUndefined();
  });
  it('stableArgsKey ignores key order', () => {
    expect(stableArgsKey({ a: 1, b: { d: 1, c: 2 } })).toBe(
      stableArgsKey({ b: { c: 2, d: 1 }, a: 1 }),
    );
  });
});

describe('resolveToolApproval', () => {
  it('asks in a watched chat and allows unattended by default', () => {
    expect(resolveToolApproval(undefined, true)).toBe('ask');
    expect(resolveToolApproval(undefined, false)).toBe('allow');
    expect(resolveToolApproval({}, true)).toBe('ask');
  });
  it('follows the agent setting for each kind of run', () => {
    expect(resolveToolApproval({ attended: 'allow' }, true)).toBe('allow');
    expect(resolveToolApproval({ unattended: 'deny' }, false)).toBe('deny');
    expect(resolveToolApproval({ unattended: 'deny' }, true)).toBe('ask');
  });
});

describe('code check approvals', () => {
  const key = ['app\u0000pnpm run lint', 'app\u0000pnpm run typecheck'].join(
    '\n',
  );

  it('asks once per set of commands, for the rest of the chat', () => {
    expect(classifyToolCall('code_check')).toEqual({
      mode: 'ask',
      scope: 'checks',
    });
    let t = 0;
    const g = new ApprovalGrants(() => t);
    const args = { checks: key };
    expect(g.consume('s1', 'code_check', args, 'checks')).toBe(false);
    const grant = g.request('s1', 'a1', 'code_check', args, 'checks');
    g.resolve('s1', grant.id, true);
    t = 60 * 60 * 1000;
    expect(g.consume('s1', 'code_check', args, 'checks')).toBe(true);
    expect(g.consume('s1', 'code_check', args, 'checks')).toBe(true);
    expect(g.consume('s2', 'code_check', args, 'checks')).toBe(false);
    expect(
      g.consume('s1', 'code_check', { checks: `${key}\n.\u0000rm` }, 'checks'),
    ).toBe(false);
  });

  it('names the commands on the card', () => {
    const g = new ApprovalGrants();
    const grant = g.request(
      's1',
      'a1',
      'code_check',
      { checks: key },
      'checks',
    );
    const spec = buildApprovalSpec(grant, 'code_check', { checks: key });
    expect(spec.title).toContain(
      'Run code checks: pnpm run lint (in app), pnpm run typecheck (in app)',
    );
    expect(parseUiSpec(spec).ok).toBe(true);
  });
});
