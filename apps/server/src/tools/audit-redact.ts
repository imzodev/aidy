const SENSITIVE_KEY =
  /pass(word|wd)?|secret|token|api[-_]?key|authorization|cookie|credential/i;
const MAX_ARGS_CHARS = 1000;

/** Inline secrets in free text, e.g. a shell command or a header value. */
const INLINE_SECRETS: [RegExp, string][] = [
  [/(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [redacted]'],
  [
    /\b(pass(?:word|wd)?|secret|token|api[-_]?key)(\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi,
    '$1$2[redacted]',
  ],
];

function scrubText(text: string): string {
  return INLINE_SECRETS.reduce(
    (out, [pattern, replacement]) => out.replace(pattern, replacement),
    text,
  );
}

/** Keys that carry what a person typed into a page. */
const TYPED_KEYS = new Set(['text', 'value']);

function clean(value: unknown, typesText: boolean): unknown {
  if (typeof value === 'string') return scrubText(value);
  if (Array.isArray(value)) return value.map((v) => clean(v, typesText));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => {
        if (SENSITIVE_KEY.test(k)) return [k, '[redacted]'];
        if (typesText && TYPED_KEYS.has(k) && typeof v === 'string') {
          return [k, `[${v.length} chars]`];
        }
        return [k, clean(v, typesText)];
      }),
    );
  }
  return value;
}

/**
 * Arguments of a risky call as they go into the audit log: secrets removed,
 * text typed into a page recorded only by length, and cut to a fixed size.
 */
export function redactToolArgs(
  toolName: string,
  args: Record<string, unknown>,
): string {
  const bare = toolName.includes('::') ? toolName.split('::')[1]! : toolName;
  const typesText = bare === 'browser_type' || bare === 'browser_fill_form';
  const json = JSON.stringify(clean(args, typesText));
  return json.length > MAX_ARGS_CHARS
    ? `${json.slice(0, MAX_ARGS_CHARS)}…`
    : json;
}
