import { randomUUID } from 'node:crypto';
import {
  ALLOW_RULE_MAX_LENGTH,
  ATTACHMENT_REF_PREFIX,
  BROWSER_APPROVAL_WINDOW_MS,
  CHECKS_APPROVAL_WINDOW_MS,
  TOOL_APPROVAL_TTL_MS,
  TOOL_APPROVAL_UI_PREFIX,
  describeAllowRule,
  isBrowserHandover,
  type RunDriver,
  type ToolApprovalClass,
  type ToolApprovalGrant,
  type UiSpec,
} from '@aidyagent/shared-types';
import {
  connectorAllowsRule,
  connectorNeedsApproval,
  describeCallArgs,
  describeConnectorCall,
} from './connector-policy.js';

const bareToolName = (toolName: string): string => {
  const i = toolName.indexOf('::');
  return i === -1 ? toolName : toolName.slice(i + 2);
};

/** Native tools that act outside the chat and are held for approval. */
const NATIVE_ASK = new Set([
  'exec_run',
  'workspace_delete',
  'channel_send',
  'git_push',
]);

/**
 * Also held in a chat with a customer: they start work that runs later without
 * asking, or change what Aidy does. Otherwise a customer could get an action
 * done through a task, a pulse or a new agent.
 */
const CUSTOMER_ASK =
  /^(tasks|task_schedules|pulses|workflow|addon|skill|agents?)_(\w+_)?(create|update|delete|execute|trigger|resume|pause|run|graph|template|appearance)$/;

/**
 * On a channel, sharing a file sends it. A customer could name any file of the
 * workspace, so the owner is asked.
 */
const MEDIA_SHARE = 'media_share';

/**
 * Cloning reaches servers in the owner's network, with the sign-in git has
 * there, so a customer could get at repositories that aren't public.
 */
const GIT_CLONE = 'git_clone';

/** Reports the person's decision; a customer or an automation has none. */
const OWNER_ONLY = new Set(['workflow_approval_resolve']);

/** A tool that only works when the owner is the one in the chat. */
export const isOwnerOnlyCall = (toolName: string, driver: RunDriver): boolean =>
  OWNER_ONLY.has(toolName) &&
  (driver === 'customer_chat' || driver === 'automation');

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

/** An MCP tool (`server::tool`) that isn't one of the browser's. */
const isConnectorTool = (toolName: string): boolean =>
  toolName.includes('::') && !bareToolName(toolName).startsWith('browser_');

/**
 * Decides whether a tool call needs the person's approval. MCP tools are named
 * `server::tool`; reading a page (navigate, snapshot, screenshot…), looking
 * something up through a connector and every other native tool stay allowed.
 * `readOnlyHint` is what the MCP server says about its tool.
 */
export function classifyToolCall(
  toolName: string,
  readOnlyHint = false,
  driver: RunDriver = 'web',
): ToolApprovalClass {
  if (NATIVE_ASK.has(toolName)) return { mode: 'ask', scope: 'call' };
  if (
    driver === 'customer_chat' &&
    (CUSTOMER_ASK.test(toolName) ||
      toolName === MEDIA_SHARE ||
      toolName === GIT_CLONE)
  ) {
    return { mode: 'ask', scope: 'call' };
  }
  // Linters and test runners execute the repo's own code.
  if (toolName === 'code_check') return { mode: 'ask', scope: 'checks' };
  const bare = bareToolName(toolName);
  if (BROWSER_PER_CALL.has(bare)) return { mode: 'ask', scope: 'call' };
  if (BROWSER_INTERACT.has(bare)) return { mode: 'ask', scope: 'browser' };
  if (
    isConnectorTool(toolName) &&
    connectorNeedsApproval(toolName, readOnlyHint)
  ) {
    return { mode: 'ask', scope: 'call' };
  }
  return { mode: 'allow' };
}

// Anything that could chain, pipe, redirect, substitute or expand turns a
// prefix rule into a way to run something else (sh and cmd.exe alike).
const SHELL_META = /[;&|<>`$()%^\n\r]/;
const PLAIN_WORD = /^[A-Za-z0-9_.:@-]+$/;
const EXEC_RULE = /^exec_run\(([\s\S]+)\)$/;
const PREFIX_SUFFIX = ' *';
const PREFIX_WORDS_MAX = 3;

// The arguments of these decide what gets destroyed, reached or run, so the
// card offers the exact command and never a prefix like `rm build *`.
const EXACT_ONLY_COMMANDS = new Set([
  'chmod',
  'chown',
  'curl',
  'dd',
  'del',
  'docker',
  'doas',
  'env',
  'erase',
  'find',
  'kill',
  'kubectl',
  'mv',
  'move',
  'nohup',
  'pkill',
  'podman',
  'rd',
  'rm',
  'rmdir',
  'rsync',
  'scp',
  'ssh',
  'sudo',
  'taskkill',
  'time',
  'timeout',
  'wget',
  'xargs',
]);
const EXACT_ONLY_GIT = new Set([
  'branch',
  'checkout',
  'clean',
  'config',
  'filter-branch',
  'push',
  'rebase',
  'remote',
  'reset',
  'restore',
  'rm',
  'stash',
  'switch',
  'worktree',
]);

const shellCommand = (args: Record<string, unknown>): string | undefined => {
  const command = args['command'];
  return typeof command === 'string' && command.trim()
    ? command.trim()
    : undefined;
};

function isExactOnly(words: readonly string[]): boolean {
  const program = words[0]?.toLowerCase().replace(/\.(exe|cmd|bat)$/, '') ?? '';
  return (
    EXACT_ONLY_COMMANDS.has(program) ||
    (program === 'git' && EXACT_ONLY_GIT.has(words[1] ?? ''))
  );
}

function suggestExecRule(command: string): string | undefined {
  // An exact rule ending in " *" would read back as a prefix rule.
  const exact = command.endsWith(PREFIX_SUFFIX)
    ? undefined
    : `exec_run(${command})`;
  const words = command.split(/\s+/);
  if (SHELL_META.test(command) || isExactOnly(words)) return exact;
  const prefix: string[] = [];
  for (const word of words) {
    if (prefix.length >= PREFIX_WORDS_MAX) break;
    if (word.startsWith('-') || !PLAIN_WORD.test(word)) break;
    prefix.push(word);
  }
  // One word is too broad: `node *` or `rm *` would allow anything.
  if (prefix.length >= 2) {
    return `exec_run(${prefix.join(' ')}${PREFIX_SUFFIX})`;
  }
  return exact;
}

/**
 * The "always allow" rule the approval card offers for this call, or
 * undefined when it offers none (code-running browser tools, overlong
 * commands, connector tools that pay, delete or can do anything).
 */
export function suggestAllowRule(
  toolName: string,
  args: Record<string, unknown>,
): string | undefined {
  if (CUSTOMER_ASK.test(toolName)) {
    return toolName.endsWith('_delete') ? undefined : toolName;
  }
  if (toolName === MEDIA_SHARE) return shareRule(args);
  // Allowing it for good would let customers clone every repository.
  if (toolName === GIT_CLONE) return undefined;
  // "Always" is about messages; which file goes out is decided each time.
  if (sendsFile(toolName, args)) return undefined;
  const policy = classifyToolCall(toolName);
  if (policy.mode === 'allow') return undefined;
  if (toolName === 'exec_run') {
    const command = shellCommand(args);
    const rule = command ? suggestExecRule(command) : undefined;
    return rule && rule.length <= ALLOW_RULE_MAX_LENGTH ? rule : undefined;
  }
  if (policy.scope === 'browser') return 'browser';
  if (policy.scope === 'checks') return toolName;
  if (isConnectorTool(toolName)) {
    return connectorAllowsRule(toolName) &&
      toolName.length <= ALLOW_RULE_MAX_LENGTH
      ? toolName
      : undefined;
  }
  // Per-call browser tools run arbitrary code: never allowed for good.
  return NATIVE_ASK.has(toolName) ? toolName : undefined;
}

/** A channel message that also sends a file. */
const sendsFile = (toolName: string, args: Record<string, unknown>): boolean =>
  toolName === 'channel_send' && args['file'] !== undefined;

/**
 * Covers one file and never a folder: with `quotes/*`, a customer could ask for
 * someone else's quote.
 */
function shareRule(args: Record<string, unknown>): string | undefined {
  const path = args['path'];
  if (typeof path !== 'string' || path.startsWith(ATTACHMENT_REF_PREFIX)) {
    return undefined;
  }
  const parts = path
    .replace(/\\/g, '/')
    .split('/')
    .filter((part) => part !== '' && part !== '.');
  if (parts.length === 0 || parts.includes('..')) return undefined;
  const rule = `${MEDIA_SHARE}(${parts.join('/')})`;
  return rule.length <= ALLOW_RULE_MAX_LENGTH ? rule : undefined;
}

function matchesExecRule(rule: string, command: string): boolean {
  const pattern = EXEC_RULE.exec(rule)?.[1];
  if (!pattern) return false;
  if (!pattern.endsWith(PREFIX_SUFFIX)) return pattern === command;
  if (SHELL_META.test(command)) return false;
  const want = pattern.slice(0, -PREFIX_SUFFIX.length).trim().split(/\s+/);
  const have = command.split(/\s+/);
  return want.length >= 2 && want.every((word, i) => have[i] === word);
}

/** True if one of the agent's "always allow" rules covers this call. */
export function matchesAllowRule(
  rules: readonly string[] | undefined,
  toolName: string,
  args: Record<string, unknown>,
): boolean {
  if (!rules?.length) return false;
  if (toolName === 'exec_run') {
    const command = shellCommand(args);
    return (
      command !== undefined && rules.some((r) => matchesExecRule(r, command))
    );
  }
  if (sendsFile(toolName, args)) return false;
  if (toolName === MEDIA_SHARE) {
    const rule = shareRule(args);
    return rule !== undefined && rules.includes(rule);
  }
  const bare = bareToolName(toolName);
  if (BROWSER_PER_CALL.has(bare)) return false;
  if (BROWSER_INTERACT.has(bare)) return rules.includes('browser');
  return rules.includes(toolName);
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

/** Like `clip`, but says how much the person isn't seeing. */
const clipCounted = (text: string, max: number): string =>
  text.length > max
    ? `${text.slice(0, max)}… (+${text.length - max} characters not shown)`
    : text;

const SHELL_COMMAND_SHOWN_MAX = 2_000;

/** One line telling the person what the call would do. */
export function describeToolCall(
  toolName: string,
  args: Record<string, unknown>,
): string {
  const str = (k: string): string | undefined =>
    typeof args[k] === 'string' ? (args[k] as string) : undefined;
  if (toolName === 'exec_run') {
    const where = str('cwd') ? ` in ${clip(str('cwd') ?? '', 120)}` : '';
    return `Run a shell command${where}: ${clipCounted(str('command') ?? stableArgsKey(args), SHELL_COMMAND_SHOWN_MAX)}`;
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
    return `Delete from the workspace: ${clipCounted(str('path') ?? stableArgsKey(args), 200)}`;
  }
  if (toolName === 'git_push') {
    return `Push the current branch of ${str('repo') ?? 'the workspace repository'} to its remote`;
  }
  if (toolName === 'channel_send') {
    const file = str('file');
    return `Send a message through a channel${file ? `, with the file ${clip(file, 200)}` : ''}: ${clipCounted(str('text') ?? str('message') ?? stableArgsKey(args), 1_000)}`;
  }
  if (isConnectorTool(toolName)) return describeConnectorCall(toolName);
  const bare = bareToolName(toolName);
  const target = str('element') ?? str('ref') ?? str('text') ?? str('key');
  return `Browser action "${bare}"${target ? ` on "${clip(target, 120)}"` : ''}`;
}

const NATIVE_TITLES: Record<string, string> = {
  exec_run: 'Run a shell command',
  code_check: "Run the project's own checks",
  workspace_delete: 'Delete from the workspace',
  git_push: 'Push to a git remote',
  channel_send: 'Send a message through a channel',
  media_share: 'Send a file to a customer',
};

/**
 * What a call does, using none of its arguments: they can hold text a stranger
 * wrote, which must not end up in the server's own wording.
 */
export function describeCallTitle(toolName: string): string {
  if (isConnectorTool(toolName)) return describeConnectorCall(toolName);
  if (isBrowserHandover(toolName)) return 'Do a step in the browser yourself';
  const words = bareToolName(toolName).replace(/[^A-Za-z0-9]+/g, ' ');
  return NATIVE_TITLES[toolName] ?? `Use ${words.trim()}`;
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
  const details = isConnectorTool(toolName) ? describeCallArgs(args) : '';
  const scopeNote =
    grant.scope === 'browser'
      ? 'Approving lets the agent interact with pages in the browser for about 10 minutes.'
      : grant.scope === 'checks'
        ? "These run the project's own scripts in the sandbox. Approving covers the same commands for the rest of this chat."
        : 'If you allow it, it runs once, as shown here.';
  return {
    id: `${TOOL_APPROVAL_UI_PREFIX}${grant.id}`,
    title: `Allow: ${clip(what, 90)}`,
    root: {
      type: 'approval',
      summary: `${what}${details && `\n\n${details}`}\n\nThis needs your approval. ${scopeNote}`,
      approveLabel: 'Allow',
      rejectLabel: 'Deny',
      ...(grant.allowRule && {
        alwaysLabel: clip(
          `Always allow ${describeAllowRule(grant.allowRule)}`,
          110,
        ),
      }),
    },
  };
}

/**
 * True for a tool result that would show a card, choices or an app carrying an
 * approval card's id. Only the gate may show one: the model can read a pending
 * id in the chat's history, and a harmless-looking card with that id would
 * approve the held call.
 */
export function imitatesApprovalCard(content: string): boolean {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    return false;
  }
  if (typeof data !== 'object' || data === null) return false;
  const type = (data as { _type?: unknown })._type;
  return (
    typeof type === 'string' &&
    type.startsWith('INTERRUPT_') &&
    JSON.stringify(data).includes(TOOL_APPROVAL_UI_PREFIX)
  );
}

/**
 * Pending and approved tool approvals, per session. In memory on purpose: a
 * server restart simply asks again.
 */
export class ApprovalGrants {
  private readonly grants = new Map<string, ToolApprovalGrant>();
  private readonly browserUntil = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Registers a pending request and returns it. `allowRule` is the "always
   * allow" rule its card offers, `heldCall` what runs once it is approved.
   */
  request(
    sessionId: string,
    agentId: string,
    toolName: string,
    args: Record<string, unknown>,
    scope: ToolApprovalGrant['scope'],
    extra: Pick<ToolApprovalGrant, 'allowRule' | 'heldCall'> = {},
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
      ...extra,
    };
    this.grants.set(grant.id, grant);
    return grant;
  }

  /**
   * Records the person's answer and returns the request it answered, or
   * undefined for an unknown, expired, already approved or other session's id.
   */
  resolve(
    sessionId: string,
    grantId: string,
    approved: boolean,
  ): ToolApprovalGrant | undefined {
    this.sweep();
    const grant = this.grants.get(grantId);
    if (!grant || grant.approved || grant.sessionId !== sessionId) {
      return undefined;
    }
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
      this.openBrowserWindow(sessionId);
      this.grants.delete(grantId);
    }
    return grant;
  }

  /** Lets a session interact with pages for a few minutes. */
  openBrowserWindow(sessionId: string): void {
    this.browserUntil.set(sessionId, this.now() + BROWSER_APPROVAL_WINDOW_MS);
  }

  /**
   * True if the call is covered by an approval; a per-call grant is used up.
   * An approval holds for the agent that asked: another agent in the same chat
   * works in another workspace.
   */
  consume(
    sessionId: string,
    agentId: string,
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
          g.agentId === agentId &&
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
        g.agentId === agentId &&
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
