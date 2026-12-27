import { findCatalogEntry } from '../mcp/catalog.js';

/**
 * Which connector (MCP) calls need the person's approval, and how they read on
 * the card.
 *
 * Servers can say a tool only reads (`readOnlyHint`), but that hint is optional
 * and comes from the server itself. So it can settle an unclear name, never
 * overrule a name that says the tool changes something.
 */

/** Preinstalled servers that only look things up. */
const LOOKUP_SERVERS = new Set([
  'brave-search',
  'context7',
  'sequential-thinking',
  'tavily',
  'time',
]);

/** Words that mean a change wherever they are in a tool's name. */
const ACTION_WORDS = new Set([
  'accept',
  'add',
  'apply',
  'approve',
  'archive',
  'assign',
  'buy',
  'cancel',
  'change',
  'commit',
  'create',
  'delete',
  'deploy',
  'destroy',
  'disable',
  'drop',
  'edit',
  'enable',
  'erase',
  'exec',
  'execute',
  'insert',
  'install',
  'invoke',
  'manage',
  'merge',
  'modify',
  'move',
  'pay',
  'publish',
  'purchase',
  'purge',
  'push',
  'refund',
  'reject',
  'remove',
  'rename',
  'replace',
  'reset',
  'restore',
  'revoke',
  'save',
  'send',
  'set',
  'share',
  'submit',
  'transfer',
  'trash',
  'unpublish',
  'update',
  'upload',
  'upsert',
  'withdraw',
  'write',
]);

/** Words that are a change only as the first word: `post_x`, not `get_post`. */
const LEADING_ACTION_WORDS = new Set([
  'book',
  'call',
  'charge',
  'close',
  'comment',
  'forward',
  'invite',
  'make',
  'order',
  'patch',
  'post',
  'put',
  'reply',
  'request',
  'run',
  'schedule',
  'start',
  'stop',
  'trigger',
]);

/** Words that mean looking something up. */
const LOOKUP_WORDS = new Set([
  'describe',
  'fetch',
  'find',
  'get',
  'lookup',
  'read',
  'retrieve',
]);

/**
 * These look something up too, but are also things that get changed:
 * `list_items` reads, `list_delete` doesn't.
 */
const LOOKUP_NOUNS = new Set(['list', 'search', 'show', 'view']);

/** Joins a lookup to a change, as in `get_or_create_customer`. */
const JOINING_WORDS = new Set(['and', 'or', 'then']);

/** What creating or changing a draft may be called. */
const DRAFTING_WORDS = new Set(['add', 'create', 'edit', 'save', 'update']);

/** Money and deletion: approved every time. */
const ALWAYS_ASK_WORDS = new Set([
  'buy',
  'charge',
  'currency',
  'delete',
  'destroy',
  'drop',
  'erase',
  'money',
  'pay',
  'payout',
  'purchase',
  'purge',
  'refund',
  'remove',
  'transfer',
  'trash',
  'withdraw',
]);

/** Tools that can do anything the service can, so a rule would cover it all. */
const CATCH_ALL_WORDS = new Set([
  'api',
  'call',
  'exec',
  'execute',
  'graphql',
  'invoke',
  'sql',
  'tool',
  'tools',
]);

const splitWords = (name: string): string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

const splitToolName = (toolName: string): [server: string, tool: string] => {
  const at = toolName.indexOf('::');
  return [toolName.slice(0, at), toolName.slice(at + 2)];
};

/** The tool's name in words, without the service's name in front. */
function toolWords(server: string, tool: string): string[] {
  const words = splitWords(tool);
  const service = new Set(splitWords(server));
  const start = words.findIndex(
    (w) => !service.has(w) || ACTION_WORDS.has(w) || LOOKUP_WORDS.has(w),
  );
  return start === -1 ? words : words.slice(start);
}

function readsAs(words: readonly string[]): 'change' | 'lookup' | 'unclear' {
  const changes = words.filter((w) => ACTION_WORDS.has(w));
  if (LEADING_ACTION_WORDS.has(words[0] ?? '')) return 'change';
  if (changes.length === 0) {
    return words.some((w) => LOOKUP_WORDS.has(w) || LOOKUP_NOUNS.has(w))
      ? 'lookup'
      : 'unclear';
  }
  const isDraft = /^drafts?$/.test(words.at(-1) ?? '');
  if (isDraft && changes.every((w) => DRAFTING_WORDS.has(w))) return 'lookup';
  if (words.some((w) => JOINING_WORDS.has(w))) return 'change';
  // `get_update_history` only looks up.
  const firstVerb = words.find(
    (w) => ACTION_WORDS.has(w) || LOOKUP_WORDS.has(w),
  );
  return firstVerb !== undefined && LOOKUP_WORDS.has(firstVerb)
    ? 'lookup'
    : 'change';
}

/** Whether a connector call must be approved. Anything unclear is. */
export function connectorNeedsApproval(
  toolName: string,
  readOnlyHint: boolean,
): boolean {
  const [server, tool] = splitToolName(toolName);
  if (LOOKUP_SERVERS.has(server)) return false;
  const reads = readsAs(toolWords(server, tool));
  return reads === 'change' || (reads === 'unclear' && !readOnlyHint);
}

/** Whether "Always allow" may be offered for a connector tool. */
export function connectorAllowsRule(toolName: string): boolean {
  const [server, tool] = splitToolName(toolName);
  const words = toolWords(server, tool);
  return !(
    words.some((w) => ALWAYS_ASK_WORDS.has(w) || CATCH_ALL_WORDS.has(w)) ||
    // `create_payment` pays; `create_payment_link` doesn't.
    /^payments?$/.test(words.at(-1) ?? '') ||
    (words[0] === 'make' && words.includes('request'))
  );
}

/** E.g. "Gmail", for a server's id or one of its tools. */
export function connectorName(serverOrTool: string): string {
  const server = serverOrTool.split('::')[0] ?? serverOrTool;
  return (
    findCatalogEntry(server)?.name ??
    splitWords(server)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ')
  );
}

/** E.g. "Use Gmail: send message". */
export function describeConnectorCall(toolName: string): string {
  const [server, tool] = splitToolName(toolName);
  return `Use ${connectorName(server)}: ${toolWords(server, tool).join(' ')}`;
}

const CONFIRMATION_SHOWN_MAX = 2_000;

/**
 * What a service says about the call it wants confirmed. It repeats text a
 * stranger may have written, so it is quoted like the arguments are.
 */
export function quoteConfirmation(message: string): string {
  const text = message
    .replace(/\r\n?/g, '\n')
    .replace(INVISIBLE, '')
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .trim();
  const shown = text.slice(0, CONFIRMATION_SHOWN_MAX);
  const rest = text.length - shown.length;
  return [
    ...shown.split('\n').map((line) => `> ${line}`),
    ...(rest > 0 ? [`(+${rest} characters not shown)`] : []),
  ].join('\n');
}

const VALUE_SHOWN_MAX = 600;
const DETAILS_SHOWN_MAX = 2_800;
const LONG_VALUE = 120;
// Control characters and text-direction marks, which can make text look like
// something it isn't.
const INVISIBLE =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/**
 * The call's arguments, one per line. Values can hold text a stranger wrote,
 * so each stays on its own line and can't pass for the card's own wording.
 * Short values come first, so a long body can't push the recipient out, and
 * whatever is cut is counted or named.
 */
export function describeCallArgs(args: Record<string, unknown>): string {
  const entries = Object.entries(args)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => {
      const text = (typeof value === 'string' ? value : JSON.stringify(value))
        .replace(/\r\n?|\n/g, ' ⏎ ')
        .replace(INVISIBLE, '');
      const name = key.replace(INVISIBLE, '').replace(/\s+/g, ' ');
      return { key: name.slice(0, 60), text };
    });
  const ordered = [
    ...entries.filter((e) => e.text.length <= LONG_VALUE),
    ...entries.filter((e) => e.text.length > LONG_VALUE),
  ];
  const lines: string[] = [];
  const hidden: string[] = [];
  let used = 0;
  for (const { key, text } of ordered) {
    const line =
      text.length > VALUE_SHOWN_MAX
        ? `> ${key}: ${text.slice(0, VALUE_SHOWN_MAX)}… (+${text.length - VALUE_SHOWN_MAX} characters not shown)`
        : `> ${key}: ${text}`;
    if (used + line.length > DETAILS_SHOWN_MAX) {
      hidden.push(key);
      continue;
    }
    used += line.length;
    lines.push(line);
  }
  if (hidden.length > 0) {
    lines.push(`Not shown: ${hidden.join(', ').slice(0, 300)}`);
  }
  return lines.join('\n');
}
