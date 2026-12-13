import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { BuiltinTool, BuiltinToolContext } from '@aidyagent/runtime';
import type { WorkspaceService } from '../../workspace/service.js';
import {
  findChunks,
  formatRepoMap,
  snippetFor,
  type CodeIndexService,
} from '../../code-index/service.js';
import { RipgrepNotFoundError } from './ripgrep.js';
import { codeFindMeta, codeMapMeta } from '../catalog.js';

const PATH_PARAM = {
  type: 'string',
  description:
    'Folder to cover, relative to the workspace (e.g. a cloned repo). Default: the whole workspace.',
} as const;

type Folder = { ok: true; root: string } | { ok: false; error: string };

async function folderOf(
  workspace: WorkspaceService,
  ctx: BuiltinToolContext,
  path: unknown,
): Promise<Folder> {
  let root: string;
  try {
    root = workspace.validatePath(
      ctx.agentId,
      typeof path === 'string' && path.trim() ? path.trim() : '.',
    );
  } catch {
    return { ok: false, error: 'path must be inside the workspace.' };
  }
  const info = await stat(root).catch(() => undefined);
  return info?.isDirectory()
    ? { ok: true, root }
    : {
        ok: false,
        error: `${String(path ?? '.')} is not a folder in the workspace.`,
      };
}

const failure = (err: unknown) => ({
  ok: false as const,
  error:
    err instanceof RipgrepNotFoundError
      ? err.message
      : `Indexing failed: ${err instanceof Error ? err.message : String(err)}`,
});

/** code_map: what a codebase defines, most-used files first. */
export function createCodeMapTool(
  workspace: WorkspaceService,
  index: CodeIndexService,
): BuiltinTool {
  return {
    name: codeMapMeta.name,
    description: codeMapMeta.description,
    parameters: { type: 'object', properties: { path: PATH_PARAM } },
    async execute(args, ctx) {
      const folder = await folderOf(workspace, ctx, args['path']);
      if (!folder.ok) return folder;
      try {
        const { files, truncated } = await index.index(folder.root);
        if (!files.length) {
          return { ok: true, content: 'No source files found there.' };
        }
        return { ok: true, content: formatRepoMap(files, truncated) };
      } catch (err) {
        return failure(err);
      }
    },
  };
}

/** code_find: code ranked by how well it matches a description. */
export function createCodeFindTool(
  workspace: WorkspaceService,
  index: CodeIndexService,
): BuiltinTool {
  return {
    name: codeFindMeta.name,
    description: codeFindMeta.description,
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'What you are looking for, in words or names, e.g. "refresh expired auth token" or "parse webhook signature".',
        },
        path: PATH_PARAM,
      },
      required: ['query'],
    },
    async execute(args, ctx) {
      const query =
        typeof args['query'] === 'string' ? args['query'].trim() : '';
      if (!query) return { ok: false, error: 'query is required.' };
      const folder = await folderOf(workspace, ctx, args['path']);
      if (!folder.ok) return folder;
      try {
        const { files } = await index.index(folder.root);
        const hits = findChunks(files, query);
        if (!hits.length) {
          return {
            ok: true,
            content: `Nothing matches "${query}". Try other words, or code_search for an exact pattern.`,
          };
        }
        const blocks = await Promise.all(
          hits.map(async (hit) => {
            const text = await readFile(
              join(folder.root, hit.path),
              'utf8',
            ).catch(() => '');
            const head = `${hit.path}:${hit.startLine}-${hit.endLine}${hit.symbol ? ` (${hit.symbol})` : ''}`;
            return `${head}\n${snippetFor(text.replace(/\r?\n$/, '').split(/\r?\n/), hit, query)}`;
          }),
        );
        return {
          ok: true,
          content: `Best matches for "${query}", best first (paths relative to ${typeof args['path'] === 'string' && args['path'].trim() ? args['path'].trim() : 'the workspace'}):\n\n${blocks.join('\n\n')}`,
        };
      } catch (err) {
        return failure(err);
      }
    },
  };
}
