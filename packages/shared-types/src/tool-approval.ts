/**
 * Approve-before-run gate for risky tool calls.
 *
 * The server classifies every tool call. `ask` calls are held until the person
 * in the chat approves them on a card; the card's answer is an ordinary user
 * message, which the model cannot forge, so the server can trust it as the
 * grant.
 */

/** Id prefix of the approval card spec; the rest is the grant id. */
export const TOOL_APPROVAL_UI_PREFIX = 'tool-approval-';

/** How long an approval stays usable. */
export const TOOL_APPROVAL_TTL_MS = 15 * 60 * 1000;

/** How long approving page interaction in the browser covers the session. */
export const BROWSER_APPROVAL_WINDOW_MS = 10 * 60 * 1000;

/**
 * How long approving a set of code check commands lasts: in practice the
 * rest of the chat. Approvals live in memory, so a restart asks again.
 */
export const CHECKS_APPROVAL_WINDOW_MS = 12 * 60 * 60 * 1000;

/** What happens to a risky call when a person is in the chat. */
export const AGENT_ATTENDED_APPROVAL_VALUES = ['ask', 'allow'] as const;
/** What happens to a risky call when nobody can answer (pulses, tasks…). */
export const AGENT_UNATTENDED_APPROVAL_VALUES = ['allow', 'deny'] as const;

/**
 * Per-agent setting for risky tools. Absent fields use the defaults: ask in a
 * chat someone is watching, allow in unattended runs (so existing automations
 * keep working until an agent is switched to `deny`).
 */
export type AgentToolApproval = {
  attended?: (typeof AGENT_ATTENDED_APPROVAL_VALUES)[number] | undefined;
  unattended?: (typeof AGENT_UNATTENDED_APPROVAL_VALUES)[number] | undefined;
};

/** What to do with a risky call for this agent in this kind of run. */
export function resolveToolApproval(
  setting: AgentToolApproval | undefined,
  attended: boolean,
): 'ask' | 'allow' | 'deny' {
  return attended
    ? (setting?.attended ?? 'ask')
    : (setting?.unattended ?? 'allow');
}

/**
 * What approving covers:
 * - `call`: this exact call (tool + arguments), once.
 * - `browser`: page interaction (click, type, fill…) for a short window.
 * - `checks`: the same code check commands, for the rest of the chat. A
 *   different set of commands asks again.
 */
export type ToolApprovalScope = 'call' | 'browser' | 'checks';

export type ToolApprovalClass =
  | { mode: 'allow' }
  | { mode: 'ask'; scope: ToolApprovalScope };

/** A pending or resolved approval request. */
export type ToolApprovalGrant = {
  id: string;
  sessionId: string;
  agentId: string;
  toolName: string;
  scope: ToolApprovalScope;
  /** Stable key of the arguments; only used by `call` scope. */
  argsKey: string;
  approved: boolean;
  expiresAt: number;
};

export type ToolApprovalAnswer = { grantId: string; approved: boolean };

/**
 * Reads the card's answer back out of a user message produced by
 * `formatUiResponse`, e.g. `Approved "Allow: …" (ui:tool-approval-abc).`
 */
export function parseToolApprovalResponse(
  content: string,
): ToolApprovalAnswer | undefined {
  const match =
    /^(Approved|Rejected|Dismissed) "[^\n]*" \(ui:tool-approval-([A-Za-z0-9_-]+)\)\./.exec(
      content,
    );
  if (!match) return undefined;
  return { grantId: match[2]!, approved: match[1] === 'Approved' };
}
