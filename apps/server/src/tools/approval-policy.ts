import { randomUUID } from 'node:crypto';
import {
  BROWSER_APPROVAL_WINDOW_MS,
  CHECKS_APPROVAL_WINDOW_MS,
  TOOL_APPROVAL_TTL_MS,
  TOOL_APPROVAL_UI_PREFIX,
  type ToolApprovalClass,
  type ToolApprovalGrant,
  type UiSpec,
} from '@aidyagent/shared-types';

/** Native tools that act outside the chat and are held for approval. */
const NATIVE_ASK = new Set([
  'exec_run',
  'workspace_delete',
  'channel_send',
  'git_push',
]);

/** Browser tools that click, type or otherwise change a page. */
const BROWSER_INTERACT = new Set([
  'browser_click',
  'browser_type',
  'browser_fill_form',
  'browser_press_key',
  'browser_select_option',
  'browser_drag',
  'browser_drop',
  'browser_handle_dialog',
]);

/** Browser tools that run arbitrary code or send local files: always per call. */
const BROWSER_PER_CALL = new Set([
  'browser_evaluate',
  'browser_file_upload',
  'browser_run_code',
  'browser_run_code_unsafe',
]);

/**
 * Decides whether a tool call needs the person's approval. MCP tools are named
 * `server::tool`; reading a page (navigate, snapshot, screenshot…) and every
 * other tool stay allowed.
 */
export function classifyToolCall(toolName: string): ToolApprovalClass {
  if (NATIVE_ASK.has(toolName)) return { mode: 'ask', scope: 'call' };
  // Linters and test runners execute the repo's own code.
  if (toolName === 'code_check') return { mode: 'ask', scope: 'checks' };
  const bare = toolName.includes('::') ? toolName.split('::')[1]! : toolName;
  if (BROWSER_PER_CALL.has(bare)) return { mode: 'ask', scope: 'call' };
  if (BROWSER_INTERACT.has(bare)) return { mode: 'ask', scope: 'browser' };
  return { mode: 'allow' };
}

/** Key order must not matter when the model repeats a call. */
export function stableArgsKey(args: Record<string, unknown>): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sort)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.entries(v as Record<string, unknown>)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, val]) => [k, sort(val)]),
          )
        : v;
  return JSON.stringify(sort(args));
}

const clip = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max)}…` : text;

/** One line telling the person what the call would do. */
export function describeToolCall(
  toolName: string,
  args: Record<string, unknown>,
): string {
  const str = (k: string): string | undefined =>
    typeof args[k] === 'string' ? (args[k] as string) : undefined;
  if (toolName === 'exec_run') {
    return `Run a shell command: ${clip(str('command') ?? stableArgsKey(args), 300)}`;
  }
  if (toolName === 'code_check') {
    // The gate passes the resolved commands as `checks` (see codeChecksKey).
    const list = (str('checks') ?? '')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [cwd, command] = line.split('\u0000');
        return cwd && cwd !== '.' ? `${command} (in ${cwd})` : command;
      });
    return `Run code checks: ${clip(list.join(', ') || 'none', 300)}`;
  }
  if (toolName === 'workspace_delete') {
    return `Delete from the workspace: ${clip(str('path') ?? stableArgsKey(args), 200)}`;
  }
  if (toolName === 'git_push') {
    return `Push the current branch of ${str('repo') ?? 'the workspace repository'} to its remote`;
  }
  if (toolName === 'channel_send') {
    return `Send a message through a channel: ${clip(str('text') ?? str('message') ?? stableArgsKey(args), 300)}`;
  }
  const bare = toolName.includes('::') ? toolName.split('::')[1]! : toolName;
  const target = str('element') ?? str('ref') ?? str('text') ?? str('key');
  return `Browser action "${bare}"${target ? ` on "${clip(target, 120)}"` : ''}`;
}

/**
 * The card shown to the person. Its id carries the grant id, which comes back
 * in their answer.
 */
export function buildApprovalSpec(
  grant: ToolApprovalGrant,
  toolName: string,
  args: Record<string, unknown>,
): UiSpec {
  const what = describeToolCall(toolName, args);
  const scopeNote =
    grant.scope === 'browser'
      ? ' Approving lets the agent interact with pages in the browser for about 10 minutes.'
      : grant.scope === 'checks'
        ? " These run the project's own scripts in the sandbox. Approving covers the same commands for the rest of this chat."
        : '';
  return {
    id: `${TOOL_APPROVAL_UI_PREFIX}${grant.id}`,
    title: `Allow: ${clip(what, 90)}`,
    root: {
      type: 'approval',
      summary: `${what}\n\nThis needs your approval. After you approve, the agent repeats the action.${scopeNote}`,
      approveLabel: 'Allow',
      rejectLabel: 'Deny',
    },
  };
}

/**
 * Pending and approved tool approvals, per session. In memory on purpose: a
 * server restart simply asks again.
 */
export class ApprovalGrants {
  private readonly grants = new Map<string, ToolApprovalGrant>();
  private readonly browserUntil = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Registers a pending request and returns it. */
  request(
    sessionId: string,
    agentId: string,
    toolName: string,
    args: Record<string, unknown>,
    scope: ToolApprovalGrant['scope'],
  ): ToolApprovalGrant {
    this.sweep();
    const grant: ToolApprovalGrant = {
      id: randomUUID().replace(/-/g, '').slice(0, 16),
      sessionId,
      agentId,
      toolName,
      scope,
      argsKey: stableArgsKey(args),
      approved: false,
      expiresAt: this.now() + TOOL_APPROVAL_TTL_MS,
    };
    this.grants.set(grant.id, grant);
    return grant;
  }

  /**
   * Records the person's answer and returns the request it answered, or
   * undefined for an unknown, expired or other session's id.
   */
  resolve(
    sessionId: string,
    grantId: string,
    approved: boolean,
  ): ToolApprovalGrant | undefined {
    const grant = this.grants.get(grantId);
    if (!grant || grant.sessionId !== sessionId) return undefined;
    if (!approved) {
      this.grants.delete(grantId);
      return grant;
    }
    grant.approved = true;
    if (grant.scope === 'checks') {
      // Covers the same commands for the rest of the chat.
      grant.expiresAt = this.now() + CHECKS_APPROVAL_WINDOW_MS;
    }
    if (grant.scope === 'browser') {
      this.browserUntil.set(sessionId, this.now() + BROWSER_APPROVAL_WINDOW_MS);
      this.grants.delete(grantId);
    }
    return grant;
  }

  /** True if the call is covered by an approval; a per-call grant is used up. */
  consume(
    sessionId: string,
    toolName: string,
    args: Record<string, unknown>,
    scope: ToolApprovalGrant['scope'],
  ): boolean {
    this.sweep();
    if (scope === 'browser') {
      return (this.browserUntil.get(sessionId) ?? 0) > this.now();
    }
    const key = stableArgsKey(args);
    if (scope === 'checks') {
      for (const g of this.grants.values()) {
        if (
          g.sessionId === sessionId &&
          g.approved &&
          g.scope === 'checks' &&
          g.argsKey === key
        ) {
          return true;
        }
      }
      return false;
    }
    for (const [id, g] of this.grants) {
      if (
        g.sessionId === sessionId &&
        g.approved &&
        g.scope === 'call' &&
        g.toolName === toolName &&
        g.argsKey === key
      ) {
        this.grants.delete(id);
        return true;
      }
    }
    return false;
  }

  private sweep(): void {
    const now = this.now();
    for (const [id, g] of this.grants) {
      if (g.expiresAt <= now) this.grants.delete(id);
    }
    for (const [s, until] of this.browserUntil) {
      if (until <= now) this.browserUntil.delete(s);
    }
  }
}
