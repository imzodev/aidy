import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CODE_INDEX_LIMITS,
  type CodeFindHit,
  type IndexedFile,
} from '@aidyagent/shared-types';
import { RipgrepNotFoundError, runRipgrep } from '../tools/code/ripgrep.js';
import {
  chunkFile,
  extractSymbols,
  identifiersOf,
  isIndexable,
  isSecondary,
  tokenize,
} from './parse.js';

const EXCLUDES = [
  '!node_modules',
  '!.git',
  '!dist',
  '!build',
  '!.next',
  '!*.min.*',
];

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next']);

/**
 * Files under root, relative with forward slashes. ripgrep honours
 * .gitignore; without it, a plain walk skips the usual build folders.
 */
async function listFiles(root: string): Promise<string[]> {
  try {
    const listed = await runRipgrep(
      [
        '--files',
        '--no-config',
        '--no-messages',
        ...EXCLUDES.flatMap((g) => ['-g', g]),
      ],
      { cwd: root },
    );
    if (listed.exitCode === 2) {
      throw new Error(
        `ripgrep error: ${listed.stderr.trim() || 'unknown error'}`,
      );
    }
    return listed.stdout
      .split('\n')
      .map((l) => l.trim().replace(/\\/g, '/'))
      .filter(Boolean);
  } catch (err) {
    if (!(err instanceof RipgrepNotFoundError)) throw err;
  }
  const out: string[] = [];
  // Bounded so a huge tree can't stall the walk; past it the index is cut anyway.
  const cap = CODE_INDEX_LIMITS.maxFiles * 4;
  const walk = async (dir: string, rel: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (out.length >= cap) return;
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await walk(join(dir, e.name), path);
      } else if (e.isFile() && !e.name.includes('.min.')) {
        out.push(path);
      }
    }
  };
  await walk(root, '');
  return out;
}

/** Lists, reads and parses source files under a folder, reusing unchanged ones. */
export class CodeIndexService {
  private readonly cache = new Map<string, Map<string, IndexedFile>>();

  async index(
    root: string,
  ): Promise<{ files: IndexedFile[]; truncated: boolean }> {
    const all = (await listFiles(root)).filter(isIndexable).sort();
    const truncated = all.length > CODE_INDEX_LIMITS.maxFiles;
    const paths = all.slice(0, CODE_INDEX_LIMITS.maxFiles);

    const previous = this.cache.get(root) ?? new Map<string, IndexedFile>();
    const next = new Map<string, IndexedFile>();
    await Promise.all(
      paths.map(async (path) => {
        const info = await stat(join(root, path)).catch(() => undefined);
        if (!info || info.size > CODE_INDEX_LIMITS.maxFileBytes) return;
        const old = previous.get(path);
        if (old && old.mtimeMs === info.mtimeMs && old.size === info.size) {
          next.set(path, old);
          return;
        }
        const text = await readFile(join(root, path), 'utf8').catch(() => '');
        if (!text || text.includes('\u0000')) return;
        const lines = text.replace(/\r?\n$/, '').split(/\r?\n/);
        // Minified or generated: one huge line tells nothing useful.
        if (text.length / lines.length > 300) return;
        const symbols = extractSymbols(path, lines);
        next.set(path, {
          path,
          mtimeMs: info.mtimeMs,
          size: info.size,
          symbols,
          chunks: chunkFile(path, lines, symbols),
          identifiers: identifiersOf(text),
        });
      }),
    );
    this.cache.set(root, next);
    return {
      files: [...next.values()].sort((a, b) => a.path.localeCompare(b.path)),
      truncated,
    };
  }
}

const GENERIC_NAMES = new Set([
  'main',
  'init',
  'index',
  'default',
  'handler',
  'render',
  'props',
  'value',
  'options',
  'config',
  'data',
  'test',
]);

/**
 * Files ranked by how much the rest of the code uses what they define:
 * each defined name counts the other files that mention it.
 */
export function rankFiles(
  files: IndexedFile[],
): { file: IndexedFile; score: number }[] {
  const mentions = new Map<string, number>();
  for (const f of files) {
    for (const id of f.identifiers)
      mentions.set(id, (mentions.get(id) ?? 0) + 1);
  }
  return files
    .map((file) => {
      const used = file.symbols
        .filter(
          (s) =>
            s.kind !== 'method' && !GENERIC_NAMES.has(s.name.toLowerCase()),
        )
        .map((s) => {
          const others = Math.max(0, (mentions.get(s.name) ?? 0) - 1);
          return Math.log2(1 + others) * (s.exported ? 1 : 0.5);
        })
        .sort((a, b) => b - a);
      // Only the most-used names count, so a long list of constants
      // doesn't outrank a small, central module.
      const score = used.slice(0, 5).reduce((n, x) => n + x, 0);
      return { file, score: isSecondary(file.path) ? score * 0.3 : score };
    })
    .sort(
      (a, b) => b.score - a.score || a.file.path.localeCompare(b.file.path),
    );
}

/** The repo map: most-used files first, with what they define. */
export function formatRepoMap(
  files: IndexedFile[],
  truncated: boolean,
): string {
  const ranked = rankFiles(files);
  const out: string[] = [];
  let used = 0;
  let shown = 0;
  for (const { file } of ranked) {
    const tops = file.symbols.filter((s) => s.kind !== 'method');
    const methods = file.symbols.filter((s) => s.kind === 'method');
    const parts = tops
      .slice(0, 12)
      .map((s) => `${s.exported ? '' : '·'}${s.kind} ${s.name}:${s.line}`);
    if (methods.length) {
      parts.push(
        `methods: ${methods
          .slice(0, 10)
          .map((m) => m.name)
          .join(', ')}${methods.length > 10 ? '…' : ''}`,
      );
    }
    const block = parts.length
      ? `${file.path}\n  ${parts.join('  ')}`
      : file.path;
    if (used + block.length > CODE_INDEX_LIMITS.mapChars) break;
    out.push(block);
    used += block.length + 1;
    shown++;
  }
  const rest = ranked.length - shown;
  return [
    `${files.length} files${truncated ? ` (only the first ${CODE_INDEX_LIMITS.maxFiles} indexed; pass path to narrow)` : ''}, most-used first. "kind name:line"; · = not exported.`,
    ...out,
    ...(rest > 0
      ? [
          `… ${rest} more files not shown. Pass path for a folder, or use code_find / code_glob.`,
        ]
      : []),
  ].join('\n');
}

const K1 = 1.2;
const B = 0.75;

/** Chunks ranked by BM25 against the query's words; at most two per file. */
export function findChunks(
  files: IndexedFile[],
  query: string,
): Omit<CodeFindHit, 'snippet'>[] {
  const words = [...new Set(tokenize(query))];
  if (!words.length) return [];
  const chunks = files.flatMap((f) => f.chunks.map((c) => ({ f, c })));
  if (!chunks.length) return [];
  const avg = chunks.reduce((n, { c }) => n + c.length, 0) / chunks.length || 1;
  const idf = new Map<string, number>();
  for (const w of words) {
    const df = chunks.filter(({ c }) => c.terms[w]).length;
    idf.set(w, Math.log(1 + (chunks.length - df + 0.5) / (df + 0.5)));
  }
  const scored = chunks
    .map(({ f, c }) => {
      let score = 0;
      let matched = 0;
      for (const w of words) {
        const tf = c.terms[w];
        if (!tf) continue;
        matched++;
        score +=
          (idf.get(w) ?? 0) *
          ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * c.length) / avg)));
      }
      // Chunks covering more of the query beat ones repeating one word.
      const weight = isSecondary(f.path) ? 0.5 : 1;
      return { f, c, score: score * weight * (0.5 + matched / words.length) };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  const perFile = new Map<string, number>();
  const hits: Omit<CodeFindHit, 'snippet'>[] = [];
  for (const { f, c, score } of scored) {
    const n = perFile.get(f.path) ?? 0;
    if (n >= 2) continue;
    perFile.set(f.path, n + 1);
    hits.push({
      path: f.path,
      startLine: c.startLine,
      endLine: c.endLine,
      ...(c.symbol ? { symbol: c.symbol } : {}),
      score: Math.round(score * 100) / 100,
    });
    if (hits.length >= CODE_INDEX_LIMITS.findResults) break;
  }
  return hits;
}

/** A few numbered lines around the chunk's line with the most query words. */
export function snippetFor(
  lines: string[],
  hit: Omit<CodeFindHit, 'snippet'>,
  query: string,
): string {
  const words = new Set(tokenize(query));
  let best = hit.startLine;
  let bestCount = -1;
  for (let i = hit.startLine; i <= Math.min(hit.endLine, lines.length); i++) {
    const n = tokenize(lines[i - 1] ?? '').filter((w) => words.has(w)).length;
    if (n > bestCount) {
      best = i;
      bestCount = n;
    }
  }
  const half = Math.floor(CODE_INDEX_LIMITS.snippetLines / 2);
  const from = Math.max(hit.startLine, best - half);
  const to = Math.min(hit.endLine, from + CODE_INDEX_LIMITS.snippetLines - 1);
  const out: string[] = [];
  for (let i = from; i <= to; i++) {
    out.push(`${String(i).padStart(5)}  ${(lines[i - 1] ?? '').slice(0, 200)}`);
  }
  return out.join('\n');
}
