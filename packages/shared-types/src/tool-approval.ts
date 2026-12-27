/**
 * Approve-before-run gate for risky tool calls.
 *
 * The server classifies every tool call. `ask` calls are held until the person
 * in the chat approves them on a card; the card's answer is an ordinary user
 * message, which the model cannot forge, so the server can trust it as the
 * grant.
 */

import type { McpConfirmationReply } from './mcp.js';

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
/** What happens to a risky call in the background (pulses, tasks…). */
export const AGENT_UNATTENDED_APPROVAL_VALUES = [
  'allow',
  'ask',
  'deny',
] as const;

/**
 * Who is behind a run. The server works it out; it is never taken from the
 * model or from a message.
 * - `web`: the person in the web chat.
 * - `owner_chat`: the owner, in their own direct chat on a channel.
 * - `customer_chat`: anyone else on a channel.
 * - `automation`: a pulse, task, workflow or API call.
 */
export type RunDriver = 'web' | 'owner_chat' | 'customer_chat' | 'automation';

/**
 * Where a chain of runs began. An agent that is given work by another agent
 * keeps the starter of the run that gave it, so handing work over can't be a
 * way around approval.
 */
export type RunStarter = {
  driver: RunDriver;
  /** The chat (or background session) the chain began in. */
  sessionId: string;
  /** The agent running there. */
  agentId: string;
  /** The manual/auto choice of the web chat it began in. */
  approvalMode?: ToolApprovalMode;
};

/** Manual (ask first) or auto (run without asking), for a chat. */
export type ToolApprovalMode = (typeof AGENT_ATTENDED_APPROVAL_VALUES)[number];

/** Most "always allow" rules one agent keeps. */
export const AGENT_ALLOW_RULES_MAX = 100;
/** Longest "always allow" rule, in characters. */
export const ALLOW_RULE_MAX_LENGTH = 300;

/**
 * Per-agent setting for risky tools. Absent fields use the defaults: ask in a
 * chat with the owner, allow in background runs (so existing automations keep
 * working until an agent is switched). Chats with customers always ask the
 * owner, or refuse when `unattended` is `deny`.
 *
 * `allow` lists calls the person chose to always allow for this agent, except
 * in chats with customers. `customerAllow` covers those: a rule made in the
 * owner's own chat must not let a stranger trigger the same action.
 * - `exec_run(<command>)`: that exact shell command.
 * - `exec_run(<prefix> *)`: commands starting with those words, when they are
 *   not chained, piped, redirected or substituted.
 * - `code_check`, `git_push`, `workspace_delete`, `channel_send`: the tool.
 * - `browser`: clicking, typing and other page interaction.
 * - `<server>::<tool>`: that connector tool.
 */
export type AgentToolApproval = {
  attended?: ToolApprovalMode | undefined;
  unattended?: (typeof AGENT_UNATTENDED_APPROVAL_VALUES)[number] | undefined;
  allow?: string[] | undefined;
  customerAllow?: string[] | undefined;
};

/** Which of an agent's two rule lists a run uses. */
export type AllowRuleList = 'allow' | 'customerAllow';

export const allowRuleListFor = (driver: RunDriver): AllowRuleList =>
  driver === 'customer_chat' ? 'customerAllow' : 'allow';

/**
 * What to do with a risky call for this agent in this kind of run. In the web
 * chat, the mode the person picked there wins over the agent's setting.
 */
export function resolveToolApproval(
  setting: AgentToolApproval | undefined,
  driver: RunDriver,
  chatMode?: ToolApprovalMode,
): 'ask' | 'allow' | 'deny' {
  switch (driver) {
    case 'web':
      return chatMode ?? setting?.attended ?? 'ask';
    case 'owner_chat':
      return setting?.attended ?? 'ask';
    case 'customer_chat':
      return setting?.unattended === 'deny' ? 'deny' : 'ask';
    case 'automation':
      return setting?.unattended ?? 'allow';
  }
}

/** How an "always allow" rule reads to the person, e.g. on its chip. */
export function describeAllowRule(rule: string): string {
  const exec = /^exec_run\(([\s\S]*)\)$/.exec(rule);
  if (exec) return `shell: ${exec[1] ?? ''}`;
  const file = /^media_share\(([\s\S]*)\)$/.exec(rule);
  if (file) return `sending the file ${file[1] ?? ''}`;
  if (rule === 'browser') return 'browser actions';
  if (rule === 'code_check') return 'code checks';
  const [server, tool] = rule.split('::');
  if (server && tool) return `${server}: ${tool.replace(/[_-]+/g, ' ')}`;
  return rule.replace(/_/g, ' ');
}

/** Props of the composer's manual/auto approval switch. */
export type ApprovalModeToggleProps = {
  /** True = auto: risky tools run without asking in this chat. */
  on: boolean;
  onToggle: () => void;
  /** `icon` = compact, for the mobile composer. */
  variant?: 'label' | 'icon';
  disabled?: boolean;
};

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

/** A held call as the model made it, so that approving it runs exactly this. */
export type HeldToolCall = {
  name: string;
  arguments: Record<string, unknown>;
  /**
   * The model's reasoning for the call. DeepSeek and MiniMax reject a history
   * where a tool call comes without it.
   */
  reasoningContent?: string;
  /** The person's answer to the service's own question about this call. */
  confirmation?: McpConfirmationReply;
};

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
  /** The "always allow" rule the card offers, if any. */
  allowRule?: string;
  /** What to run once approved. Absent when approving opens a window instead. */
  heldCall?: HeldToolCall;
};

/** Card field set when the person picks "Always allow". */
export const TOOL_APPROVAL_ALWAYS_FIELD = 'always';

export type ToolApprovalAnswer = {
  grantId: string;
  approved: boolean;
  /** The person chose to always allow calls like this one for the agent. */
  always?: boolean;
};

/**
 * Reads the card's answer back out of a user message produced by
 * `formatUiResponse`, e.g. `Approved "Allow: …" (ui:tool-approval-abc).`,
 * followed by `- always: true` when the person picked "Always allow".
 */
export function parseToolApprovalResponse(
  content: string,
): ToolApprovalAnswer | undefined {
  const match =
    /^(Approved|Rejected|Dismissed) "[^\n]*" \(ui:tool-approval-([A-Za-z0-9_-]+)\)\.(\n- always: true)?/.exec(
      content,
    );
  if (!match?.[2]) return undefined;
  const approved = match[1] === 'Approved';
  return {
    grantId: match[2],
    approved,
    ...(approved && match[3] ? { always: true } : {}),
  };
}
