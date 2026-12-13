import {
  CODE_INDEX_LIMITS,
  type CodeChunk,
  type CodeSymbol,
  type CodeSymbolRule,
} from '@aidyagent/shared-types';

const JS_KEYWORDS = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'return',
  'function',
  'constructor',
  'super',
  'await',
  'typeof',
  'new',
]);

const hasExport = (m: RegExpExecArray) => Boolean(m[1]);
const notPrivate = (_: RegExpExecArray, n: string) => !n.startsWith('_');
const capitalised = (_: RegExpExecArray, n: string) => /^[A-Z]/.test(n);

const JS: CodeSymbolRule[] = [
  {
    re: /^(export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
    kind: 'function',
    name: 2,
    exported: hasExport,
  },
  {
    re: /^(export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
    kind: 'class',
    name: 2,
    exported: hasExport,
  },
  {
    re: /^(export\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/,
    kind: 'interface',
    name: 2,
    exported: hasExport,
  },
  {
    re: /^(export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)\s*[=<]/,
    kind: 'type',
    name: 2,
    exported: hasExport,
  },
  {
    re: /^(export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/,
    kind: 'enum',
    name: 2,
    exported: hasExport,
  },
  {
    re: /^(export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(async\s+)?(\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>|function\b)?/,
    kind: (m) => (m[4] ? 'function' : 'const'),
    name: 2,
    exported: hasExport,
  },
  {
    re: /^\s{2,4}(?:(?:public|private|protected|static|async|readonly|override|get|set)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\([^)]*\)\s*(?::\s*[^{=]+)?\{\s*$/,
    kind: 'method',
    name: 1,
    exported: () => false,
  },
];

const PY: CodeSymbolRule[] = [
  { re: /^class\s+(\w+)/, kind: 'class', name: 1, exported: notPrivate },
  {
    re: /^(?:async\s+)?def\s+(\w+)/,
    kind: 'function',
    name: 1,
    exported: notPrivate,
  },
  {
    re: /^\s{4}(?:async\s+)?def\s+(\w+)/,
    kind: 'method',
    name: 1,
    exported: () => false,
  },
];

const GO: CodeSymbolRule[] = [
  {
    re: /^func\s+(\([^)]*\)\s*)?(\w+)/,
    kind: (m) => (m[1] ? 'method' : 'function'),
    name: 2,
    exported: capitalised,
  },
  {
    re: /^type\s+(\w+)\s+(struct|interface)?/,
    kind: (m) =>
      m[2] === 'struct' ? 'class' : m[2] === 'interface' ? 'interface' : 'type',
    name: 1,
    exported: capitalised,
  },
];

const RUST: CodeSymbolRule[] = [
  {
    re: /^\s*(pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+(\w+)/,
    kind: 'function',
    name: 2,
    exported: hasExport,
  },
  {
    re: /^(pub(?:\([^)]*\))?\s+)?(struct|enum|trait|mod|type)\s+(\w+)/,
    kind: (m) =>
      m[2] === 'struct'
        ? 'class'
        : m[2] === 'enum'
          ? 'enum'
          : m[2] === 'trait'
            ? 'interface'
            : m[2] === 'mod'
              ? 'module'
              : 'type',
    name: 3,
    exported: hasExport,
  },
];

const JAVA_LIKE: CodeSymbolRule[] = [
  {
    re: /^\s*(public\s+)?(?:(?:private|protected|internal|abstract|final|static|sealed|open|data|partial)\s+)*(class|interface|enum|record|object)\s+(\w+)/,
    kind: (m) =>
      m[2] === 'interface' ? 'interface' : m[2] === 'enum' ? 'enum' : 'class',
    name: 3,
    exported: hasExport,
  },
  {
    re: /^\s*(?:(?:public|private|protected|internal|override|suspend)\s+)*fun\s+(?:<[^>]*>\s*)?(\w+)/,
    kind: 'function',
    name: 1,
    exported: () => true,
  },
];

const RUBY: CodeSymbolRule[] = [
  {
    re: /^\s*(class|module)\s+([A-Z]\w*(?:::\w+)*)/,
    kind: (m) => (m[1] === 'module' ? 'module' : 'class'),
    name: 2,
    exported: () => true,
  },
  {
    re: /^\s*def\s+(?:self\.)?(\w+[?!]?)/,
    kind: 'method',
    name: 1,
    exported: notPrivate,
  },
];

const PHP: CodeSymbolRule[] = [
  {
    re: /^\s*(?:(?:abstract|final)\s+)?(class|interface|trait|enum)\s+(\w+)/,
    kind: (m) => (m[1] === 'interface' ? 'interface' : 'class'),
    name: 2,
    exported: () => true,
  },
  {
    re: /^\s*(?:(?:public|private|protected|static)\s+)*function\s+(\w+)/,
    kind: 'function',
    name: 1,
    exported: () => true,
  },
];

const RULES: Record<string, CodeSymbolRule[]> = {
  ts: JS,
  tsx: JS,
  mts: JS,
  cts: JS,
  js: JS,
  jsx: JS,
  mjs: JS,
  cjs: JS,
  py: PY,
  go: GO,
  rs: RUST,
  java: JAVA_LIKE,
  kt: JAVA_LIKE,
  cs: JAVA_LIKE,
  scala: JAVA_LIKE,
  swift: JAVA_LIKE,
  rb: RUBY,
  php: PHP,
};

/** Text files worth indexing even without symbol rules. */
const PLAIN = new Set([
  'md',
  'mdx',
  'c',
  'h',
  'cpp',
  'hpp',
  'cc',
  'vue',
  'svelte',
  'sql',
  'sh',
  'yaml',
  'yml',
  'toml',
  'graphql',
  'proto',
]);

export function extensionOf(path: string): string {
  const dot = path.lastIndexOf('.');
  return dot === -1 ? '' : path.slice(dot + 1).toLowerCase();
}

export function isIndexable(path: string): boolean {
  const ext = extensionOf(path);
  return ext in RULES || PLAIN.has(ext);
}

export function extractSymbols(path: string, lines: string[]): CodeSymbol[] {
  const rules = RULES[extensionOf(path)];
  if (!rules) return [];
  const out: CodeSymbol[] = [];
  lines.forEach((line, i) => {
    for (const rule of rules) {
      const m = rule.re.exec(line);
      const name = m?.[rule.name];
      if (!m || !name || JS_KEYWORDS.has(name)) continue;
      out.push({
        name,
        kind: typeof rule.kind === 'function' ? rule.kind(m) : rule.kind,
        line: i + 1,
        exported: rule.exported(m, name),
      });
      break;
    }
  });
  return out;
}

const STOPWORDS = new Set(
  (
    'the a an and or of to in on for with is are be by as at it this that ' +
    'from into where what which how when do does use used using get set ' +
    'new return const let var function class import export default if else ' +
    'true false null undefined void self this'
  ).split(' '),
);

function stem(word: string): string {
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) {
    return word.slice(0, -1);
  }
  return word;
}

/** Words of text and identifiers: `refreshAuthToken` → refresh, auth, token. */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[^A-Za-z0-9]+/)) {
    if (!raw) continue;
    const parts = raw
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .split(' ');
    for (const p of parts) {
      const w = p.toLowerCase();
      if (w.length < 2 || /^\d+$/.test(w) || STOPWORDS.has(w)) continue;
      out.push(stem(w));
    }
  }
  return out;
}

/** Identifiers long enough to tell files apart by. */
export function identifiersOf(text: string): string[] {
  return [...new Set(text.match(/[A-Za-z_$][\w$]{3,}/g) ?? [])];
}

function count(words: string[], into: Record<string, number>, weight = 1) {
  for (const w of words) into[w] = (into[w] ?? 0) + weight;
}

/**
 * Splits a file at its top-level definitions (and every chunkLines lines),
 * counting words per chunk. Path and symbol names weigh more than body text.
 */
export function chunkFile(
  path: string,
  lines: string[],
  symbols: CodeSymbol[],
): CodeChunk[] {
  const size = CODE_INDEX_LIMITS.chunkLines;
  const tops = symbols.filter((s) => s.kind !== 'method');
  const starts = [...new Set([1, ...tops.map((s) => s.line)])].sort(
    (a, b) => a - b,
  );
  const bounds: [number, number][] = [];
  starts.forEach((start, i) => {
    const end = (starts[i + 1] ?? lines.length + 1) - 1;
    for (let s = start; s <= end; s += size) {
      bounds.push([s, Math.min(end, s + size - 1)]);
    }
  });
  const pathWords = tokenize(path);
  return bounds
    .filter(([s, e]) => e >= s)
    .map(([startLine, endLine]) => {
      const terms: Record<string, number> = {};
      const body = tokenize(lines.slice(startLine - 1, endLine).join('\n'));
      count(body, terms);
      count(pathWords, terms, 2);
      const symbol = symbols.find(
        (s) => s.line >= startLine && s.line <= endLine,
      );
      if (symbol) count(tokenize(symbol.name), terms, 3);
      return {
        startLine,
        endLine,
        ...(symbol ? { symbol: symbol.name } : {}),
        terms,
        length: body.length + pathWords.length,
      };
    });
}

/** Tests, fixtures and docs rank below the code they describe. */
export function isSecondary(path: string): boolean {
  return /(^|\/)(__tests__|__mocks__|tests?|fixtures?|docs?)\/|\.(test|spec|stories)\.[a-z]+$|\.mdx?$/i.test(
    path,
  );
}
