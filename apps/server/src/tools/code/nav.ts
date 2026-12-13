import { readFile } from 'node:fs/promises';
import { relative, sep } from 'node:path';
import type { BuiltinTool } from '@aidyagent/runtime';
import {
  LSP_ACTIONS,
  LSP_LIMITS,
  type LspAction,
  type LspDiagnostic,
  type LspLocation,
} from '@aidyagent/shared-types';
import type { WorkspaceService } from '../../workspace/service.js';
import { uriToPath, type LspService } from '../../lsp/service.js';
import { codeNavMeta } from '../catalog.js';

const SEVERITY = ['', 'error', 'warning', 'info', 'hint'];

/** Column of `symbol` on the line (whole word), or of the first name on it. */
export function columnOf(
  lineText: string,
  symbol: string | undefined,
): number | undefined {
  if (!symbol) {
    const lead =
      /^\s*(?:(?:export|default|import|const|let|var|function|class|def|async|pub|fn|func|type|interface|static|public|private|protected)\s+)*/.exec(
        lineText,
      )?.[0].length ?? 0;
    const m = /[A-Za-z_$][\w$]*/.exec(lineText.slice(lead));
    return m ? lead + m.index : undefined;
  }
  const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(^|[^\\w$])(${escaped})(?![\\w$])`).exec(lineText);
  return m ? m.index + m[1]!.length : undefined;
}

/** Workspace-relative path, or a short library path for files outside it. */
function shown(root: string, abs: string): string {
  const rel = relative(root, abs);
  if (!rel.startsWith('..')) return rel.split(sep).join('/');
  const parts = abs.split(sep);
  const nm = parts.lastIndexOf('node_modules');
  return `[library] ${(nm >= 0 ? parts.slice(nm + 1) : parts.slice(-3)).join('/')}`;
}

async function describe(root: string, locations: LspLocation[], limit: number) {
  const cache = new Map<string, string[]>();
  const out: string[] = [];
  for (const loc of locations.slice(0, limit)) {
    const abs = uriToPath(loc.uri);
    if (!abs) continue;
    let lines = cache.get(abs);
    if (!lines) {
      lines = (await readFile(abs, 'utf8').catch(() => '')).split(/\r?\n/);
      cache.set(abs, lines);
    }
    const n = loc.range.start.line;
    const text = (lines[n] ?? '').trim().slice(0, 160);
    out.push(
      `${shown(root, abs)}:${n + 1}:${loc.range.start.character + 1}  ${text}`,
    );
  }
  if (locations.length > limit) out.push(`… ${locations.length - limit} more.`);
  return out.join('\n');
}

function formatDiagnostics(items: LspDiagnostic[]): string {
  if (!items.length) return 'No problems reported in this file.';
  const sorted = [...items].sort(
    (a, b) =>
      (a.severity ?? 1) - (b.severity ?? 1) ||
      a.range.start.line - b.range.start.line,
  );
  return sorted
    .slice(0, 50)
    .map(
      (d) =>
        `${d.range.start.line + 1}:${d.range.start.character + 1} ${SEVERITY[d.severity ?? 1] ?? 'error'}${d.code !== undefined ? ` [${d.source ? `${d.source} ` : ''}${d.code}]` : ''}: ${d.message.split('\n')[0]}`,
    )
    .concat(sorted.length > 50 ? [`… ${sorted.length - 50} more.`] : [])
    .join('\n');
}

/** code_nav: definition, references, hover types and diagnostics via LSP. */
export function createCodeNavTool(
  workspace: WorkspaceService,
  lsp: LspService,
): BuiltinTool {
  return {
    name: codeNavMeta.name,
    description: codeNavMeta.description,
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [...LSP_ACTIONS],
          description:
            'definition: where the name is defined. references: everywhere it is used. hover: its type and docs. diagnostics: type and lint errors in the file (line not needed).',
        },
        path: {
          type: 'string',
          description: 'File, relative to the workspace.',
        },
        line: {
          type: 'number',
          description: 'Line the name is on (1-based, as code_read shows).',
        },
        symbol: {
          type: 'string',
          description:
            'The name on that line to look up, e.g. "refreshToken". Default: the first name on the line.',
        },
      },
      required: ['action', 'path'],
    },
    async execute(args, ctx) {
      const action = args['action'] as LspAction;
      if (!LSP_ACTIONS.includes(action)) {
        return {
          ok: false,
          error: `action must be one of ${LSP_ACTIONS.join(', ')}.`,
        };
      }
      const path = typeof args['path'] === 'string' ? args['path'].trim() : '';
      if (!path) return { ok: false, error: 'path is required.' };
      let file: string;
      try {
        file = workspace.validatePath(ctx.agentId, path);
      } catch {
        return { ok: false, error: 'path must be inside the workspace.' };
      }
      const text = await readFile(file, 'utf8').catch(() => undefined);
      if (text === undefined)
        return { ok: false, error: `${path} is not a readable file.` };
      const root = workspace.getWorkspacePath(ctx.agentId);

      try {
        if (action === 'diagnostics') {
          return {
            ok: true,
            content: formatDiagnostics(await lsp.diagnostics(root, file)),
          };
        }
        const lineNo =
          typeof args['line'] === 'number' ? Math.floor(args['line']) : 0;
        const lines = text.split(/\r?\n/);
        const lineText = lines[lineNo - 1];
        if (lineText === undefined) {
          return {
            ok: false,
            error: `line must be between 1 and ${lines.length}.`,
          };
        }
        const symbol =
          typeof args['symbol'] === 'string' && args['symbol'].trim()
            ? args['symbol'].trim()
            : undefined;
        const character = columnOf(lineText, symbol);
        if (character === undefined) {
          return {
            ok: false,
            error: `${symbol ? `"${symbol}" isn't` : 'No name is'} on line ${lineNo}: ${lineText.trim().slice(0, 160)}`,
          };
        }
        const position = { line: lineNo - 1, character };
        const label =
          symbol ?? lineText.slice(character).match(/^[\w$]+/)?.[0] ?? 'it';
        if (action === 'hover') {
          const info = await lsp.hover(root, file, position);
          return {
            ok: true,
            content: info || `No type information for ${label}.`,
          };
        }
        const locations =
          action === 'definition'
            ? await lsp.definition(root, file, position)
            : await lsp.references(root, file, position);
        if (!locations.length) {
          return {
            ok: true,
            content: `No ${action === 'definition' ? 'definition' : 'references'} found for ${label}.`,
          };
        }
        const limit = action === 'definition' ? 10 : LSP_LIMITS.maxReferences;
        const head =
          action === 'definition'
            ? `${label} is defined at:`
            : `${locations.length} reference${locations.length === 1 ? '' : 's'} to ${label}:`;
        return {
          ok: true,
          content: `${head}\n${await describe(root, locations, limit)}`,
        };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  };
}
