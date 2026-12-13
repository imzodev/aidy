import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  LSP_LIMITS,
  type LspDiagnostic,
  type LspLanguage,
  type LspLocation,
  type LspPosition,
} from '@aidyagent/shared-types';
import { LspConnection } from './connection.js';
import { languageIdOf, languageOf, serverSpec } from './servers.js';
import { createLogger } from '../lib/logger.js';

const log = createLogger('lsp');

const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

/** One running language server for one project folder. */
class LspServer {
  readonly connection: LspConnection;
  /** Text last sent per open file, to send changes only when needed. */
  private readonly open = new Map<string, { version: number; text: string }>();
  /** Latest diagnostics per file and when they arrived. */
  private readonly diagnostics = new Map<
    string,
    { items: LspDiagnostic[]; at: number }
  >();
  lastUsed = Date.now();
  ready: Promise<void>;

  constructor(
    readonly language: LspLanguage,
    readonly root: string,
  ) {
    const spec = serverSpec(language);
    const connection = new LspConnection(spec.command, spec.args, root);
    this.connection = connection;
    connection.on('textDocument/publishDiagnostics', (params) => {
      const p = params as { uri: string; diagnostics: LspDiagnostic[] };
      this.diagnostics.set(fileKey(p.uri), {
        items: p.diagnostics,
        at: Date.now(),
      });
    });
    const rootUri = pathToFileURL(root).href;
    this.ready = (async () => {
      await connection.request(
        'initialize',
        {
          processId: process.pid,
          rootUri,
          workspaceFolders: [{ uri: rootUri, name: 'workspace' }],
          initializationOptions: spec.initializationOptions ?? {},
          capabilities: {
            textDocument: {
              synchronization: { didSave: false },
              definition: { linkSupport: false },
              references: {},
              hover: { contentFormat: ['markdown', 'plaintext'] },
              publishDiagnostics: { relatedInformation: false },
            },
            workspace: { workspaceFolders: true, configuration: true },
          },
        },
        LSP_LIMITS.requestTimeoutMs,
      );
      connection.notify('initialized', {});
    })();
  }

  /** Opens the file, or sends its new text if it changed on disk. */
  async sync(path: string): Promise<{ uri: string; sentAt: number }> {
    const uri = pathToFileURL(path).href;
    const text = await readFile(path, 'utf8');
    const known = this.open.get(uri);
    const sentAt = Date.now();
    if (!known) {
      this.connection.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: languageIdOf(path), version: 1, text },
      });
      this.open.set(uri, { version: 1, text });
    } else if (known.text !== text) {
      const version = known.version + 1;
      this.connection.notify('textDocument/didChange', {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
      this.open.set(uri, { version, text });
    } else {
      return { uri, sentAt: 0 };
    }
    return { uri, sentAt };
  }

  /**
   * Diagnostics newer than `since`, once the server has gone quiet for a
   * moment (servers often publish a quick pass, then the full one).
   */
  async diagnosticsFor(uri: string, since: number): Promise<LspDiagnostic[]> {
    const key = fileKey(uri);
    const deadline = Date.now() + LSP_LIMITS.diagnosticsWaitMs;
    for (;;) {
      const d = this.diagnostics.get(key);
      const now = Date.now();
      if (d && d.at >= since && now - d.at >= 800) return d.items;
      if (now > deadline) return d?.items ?? [];
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  /**
   * Waits until a just-sent file has been analysed: its first diagnostics
   * mark the project as loaded, before which answers can be partial.
   */
  async analysed(uri: string, sentAt: number): Promise<void> {
    if (!sentAt) return;
    const key = fileKey(uri);
    const deadline = Date.now() + LSP_LIMITS.diagnosticsWaitMs;
    while (Date.now() < deadline) {
      if ((this.diagnostics.get(key)?.at ?? 0) >= sentAt) return;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

/**
 * Starts language servers on demand, one per language and project folder,
 * keeps a few running and stops idle ones.
 */
export class LspService {
  private readonly servers = new Map<string, LspServer>();
  private readonly timer: NodeJS.Timeout;

  constructor() {
    this.timer = setInterval(() => this.stopIdle(), 60_000);
    this.timer.unref();
  }

  /** Nearest folder with one of the language's project files, inside the workspace. */
  projectRoot(
    workspaceRoot: string,
    file: string,
    language: LspLanguage,
  ): string {
    const markers = serverSpec(language).rootMarkers;
    for (
      let dir = dirname(file);
      inside(workspaceRoot, dir);
      dir = dirname(dir)
    ) {
      if (markers.some((m) => existsSync(join(dir, m)))) return dir;
      if (dir === workspaceRoot) break;
    }
    return workspaceRoot;
  }

  private async serverFor(
    workspaceRoot: string,
    file: string,
  ): Promise<LspServer> {
    const language = languageOf(file);
    if (!language) {
      throw new Error(
        'Language navigation covers TypeScript/JavaScript, Python, Go and Rust files.',
      );
    }
    const root = this.projectRoot(workspaceRoot, file, language);
    const key = `${language}\u0000${root}`;
    let server = this.servers.get(key);
    if (server?.connection.closed) {
      this.servers.delete(key);
      server = undefined;
    }
    if (!server) {
      this.evict();
      server = new LspServer(language, root);
      this.servers.set(key, server);
      log.info('Started language server', { language, root });
    }
    server.lastUsed = Date.now();
    try {
      await server.ready;
    } catch (err) {
      this.servers.delete(key);
      void server.connection.shutdown();
      const closed = server.connection.closed;
      const missing =
        closed && /ENOENT/.test(closed.message)
          ? serverSpec(language).missingHint
          : undefined;
      throw new Error(
        missing ??
          `The ${language} language server didn't start: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return server;
  }

  private evict() {
    while (this.servers.size >= LSP_LIMITS.maxServers) {
      const [key, oldest] = [...this.servers.entries()].sort(
        (a, b) => a[1].lastUsed - b[1].lastUsed,
      )[0]!;
      this.servers.delete(key);
      void oldest.connection.shutdown();
    }
  }

  private stopIdle() {
    const cutoff = Date.now() - LSP_LIMITS.idleMs;
    for (const [key, s] of this.servers) {
      if (s.lastUsed < cutoff) {
        this.servers.delete(key);
        void s.connection.shutdown();
      }
    }
  }

  async definition(
    workspaceRoot: string,
    file: string,
    position: LspPosition,
  ): Promise<LspLocation[]> {
    const server = await this.serverFor(workspaceRoot, file);
    const { uri, sentAt } = await server.sync(file);
    await server.analysed(uri, sentAt);
    const result = await server.connection.request<
      | LspLocation
      | LspLocation[]
      | { targetUri: string; targetSelectionRange: LspLocation['range'] }[]
      | null
    >(
      'textDocument/definition',
      { textDocument: { uri }, position },
      LSP_LIMITS.requestTimeoutMs,
    );
    return normalizeLocations(result);
  }

  async references(
    workspaceRoot: string,
    file: string,
    position: LspPosition,
  ): Promise<LspLocation[]> {
    const server = await this.serverFor(workspaceRoot, file);
    const { uri, sentAt } = await server.sync(file);
    await server.analysed(uri, sentAt);
    const result = await server.connection.request<LspLocation[] | null>(
      'textDocument/references',
      {
        textDocument: { uri },
        position,
        context: { includeDeclaration: false },
      },
      LSP_LIMITS.requestTimeoutMs,
    );
    return result ?? [];
  }

  async hover(
    workspaceRoot: string,
    file: string,
    position: LspPosition,
  ): Promise<string> {
    const server = await this.serverFor(workspaceRoot, file);
    const { uri, sentAt } = await server.sync(file);
    await server.analysed(uri, sentAt);
    const result = await server.connection.request<{
      contents: unknown;
    } | null>(
      'textDocument/hover',
      { textDocument: { uri }, position },
      LSP_LIMITS.requestTimeoutMs,
    );
    return hoverText(result?.contents);
  }

  async diagnostics(
    workspaceRoot: string,
    file: string,
  ): Promise<LspDiagnostic[]> {
    const server = await this.serverFor(workspaceRoot, file);
    const { uri, sentAt } = await server.sync(file);
    return server.diagnosticsFor(uri, sentAt);
  }

  async stopAll(): Promise<void> {
    clearInterval(this.timer);
    const all = [...this.servers.values()];
    this.servers.clear();
    await Promise.all(all.map((s) => s.connection.shutdown()));
  }
}

function normalizeLocations(result: unknown): LspLocation[] {
  if (!result) return [];
  const list = Array.isArray(result) ? result : [result];
  return list.flatMap((l: Record<string, unknown>) =>
    typeof l['targetUri'] === 'string'
      ? [
          {
            uri: l['targetUri'],
            range: l['targetSelectionRange'] as LspLocation['range'],
          },
        ]
      : typeof l['uri'] === 'string'
        ? [l as unknown as LspLocation]
        : [],
  );
}

function hoverText(contents: unknown): string {
  const part = (c: unknown): string =>
    typeof c === 'string'
      ? c
      : c && typeof c === 'object' && 'value' in c
        ? String((c as { value: unknown }).value)
        : '';
  const text = Array.isArray(contents)
    ? contents.map(part).filter(Boolean).join('\n\n')
    : part(contents);
  return text.length > LSP_LIMITS.hoverChars
    ? `${text.slice(0, LSP_LIMITS.hoverChars)}…`
    : text;
}

/** Same key for every spelling of a file's URI (e.g. c%3A vs C: on Windows). */
function fileKey(uri: string): string {
  const path = uriToPath(uri) ?? uri;
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

export function uriToPath(uri: string): string | undefined {
  try {
    return resolve(fileURLToPath(uri));
  } catch {
    return undefined;
  }
}
