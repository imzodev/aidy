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
 * What approving covers:
 * - `call`: this exact call (tool + arguments), once.
 * - `browser`: page interaction (click, type, fill…) for a short window.
 */
export type ToolApprovalScope = 'call' | 'browser';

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
