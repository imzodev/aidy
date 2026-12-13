import { createHash } from 'node:crypto';
import {
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import {
  CHECKPOINTED_TOOLS,
  CHECKPOINT_ABSENT,
  CHECKPOINT_LIMITS,
  type CheckpointEntry,
  type CheckpointFile,
  type CheckpointManifest,
  type RunCheckpointSummary,
  type UndoCheckpointResult,
} from '@aidyagent/shared-types';
import type { WorkspaceService } from '../workspace/service.js';
import { createLogger } from '../lib/logger.js';

const log = createLogger('checkpoints');

const SAFE_ID = /^[\w-]+$/;
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const toPosix = (p: string) => p.split(sep).join('/');

async function hashOf(path: string): Promise<string> {
  try {
    return hash(await readFile(path));
  } catch {
    return CHECKPOINT_ABSENT;
  }
}

async function listFiles(dir: string, limit: number): Promise<string[] | null> {
  const out: string[] = [];
  const walk = async (d: string): Promise<boolean> => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      if (e.isDirectory()) {
        if (!(await walk(full))) return false;
      } else if (e.isFile()) {
        out.push(full);
        if (out.length > limit) return false;
      }
    }
    return true;
  };
  return (await walk(dir)) ? out : null;
}

/** What a reply did to one file, or undefined if it ended where it began. */
function changeOf(e: CheckpointEntry): CheckpointFile | undefined {
  if (e.beforeHash === e.afterHash) return undefined;
  if (e.beforeHash === 'folder') {
    return { path: `${e.path}/`, change: 'deleted', restorable: false };
  }
  return {
    path: e.path,
    change:
      e.beforeHash === CHECKPOINT_ABSENT
        ? 'created'
        : e.afterHash === CHECKPOINT_ABSENT
          ? 'deleted'
          : 'modified',
    restorable: !e.tooLarge,
  };
}

/**
 * Keeps a copy of each file before an agent's file tools first change it in
 * a reply, under `<baseDir>/<sessionId>/<runId>/`, so the reply's changes
 * can be undone. Changes made through shell commands aren't seen.
 */
export class CheckpointService {
  /** Serialises work per run so parallel tool calls don't race. */
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly baseDir: string,
    private readonly workspace: WorkspaceService,
  ) {}

  private runDir(sessionId: string, runId: string): string | undefined {
    return SAFE_ID.test(sessionId) && SAFE_ID.test(runId)
      ? join(this.baseDir, sessionId, runId)
      : undefined;
  }

  private queue<T>(key: string, work: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve();
    const next = prev.then(work, work);
    this.queues.set(
      key,
      next.catch(() => undefined),
    );
    return next;
  }

  private async readManifest(
    dir: string,
  ): Promise<CheckpointManifest | undefined> {
    try {
      return JSON.parse(
        await readFile(join(dir, 'manifest.json'), 'utf8'),
      ) as CheckpointManifest;
    } catch {
      return undefined;
    }
  }

  private async writeManifest(dir: string, m: CheckpointManifest) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(m));
  }

  /** Absolute files a tool call is about to touch (a folder's files too). */
  private async targets(
    agentId: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<{ files: string[]; folder?: string } | undefined> {
    if (!(CHECKPOINTED_TOOLS as readonly string[]).includes(toolName)) {
      return undefined;
    }
    const path = args['path'];
    if (typeof path !== 'string' || !path.trim()) return undefined;
    let abs: string;
    try {
      abs = this.workspace.validatePath(agentId, path);
    } catch {
      return undefined;
    }
    const info = await stat(abs).catch(() => undefined);
    if (!info?.isDirectory()) return { files: [abs] };
    if (toolName !== 'workspace_delete') return undefined;
    const files = await listFiles(abs, CHECKPOINT_LIMITS.maxFolderFiles);
    return files ? { files } : { files: [], folder: abs };
  }

  /** Copies the files a file-tool call is about to change, once per reply. */
  async beforeTool(
    agentId: string,
    sessionId: string,
    runId: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<void> {
    const dir = this.runDir(sessionId, runId);
    if (!dir) return;
    await this.queue(`${sessionId}/${runId}`, async () => {
      const t = await this.targets(agentId, toolName, args);
      if (!t) return;
      const root = this.workspace.getWorkspacePath(agentId);
      const existing = await this.readManifest(dir);
      const m: CheckpointManifest = existing ?? {
        sessionId,
        runId,
        agentId,
        createdAt: new Date().toISOString(),
        entries: [],
      };
      if (!existing) await this.prune(sessionId);
      const known = new Set(m.entries.map((e) => e.path));
      if (t.folder) {
        const path = toPosix(relative(root, t.folder));
        if (!known.has(path)) {
          m.entries.push({
            path,
            beforeHash: 'folder',
            afterHash: 'folder',
            tooLarge: true,
          });
        }
      }
      for (const abs of t.files) {
        const path = toPosix(relative(root, abs));
        if (known.has(path)) continue;
        known.add(path);
        const info = await stat(abs).catch(() => undefined);
        if (!info) {
          m.entries.push({
            path,
            beforeHash: CHECKPOINT_ABSENT,
            afterHash: CHECKPOINT_ABSENT,
          });
          continue;
        }
        if (info.size > CHECKPOINT_LIMITS.maxFileBytes) {
          const h = await hashOf(abs);
          m.entries.push({ path, beforeHash: h, afterHash: h, tooLarge: true });
          continue;
        }
        const data = await readFile(abs);
        const blob = `${m.entries.length}.bin`;
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, blob), data);
        const h = hash(data);
        m.entries.push({ path, beforeHash: h, afterHash: h, blob });
      }
      await this.writeManifest(dir, m);
    });
  }

  /** Records how the touched files look now, to spot later changes. */
  async afterTool(
    agentId: string,
    sessionId: string,
    runId: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<void> {
    const dir = this.runDir(sessionId, runId);
    if (!dir) return;
    if (!(CHECKPOINTED_TOOLS as readonly string[]).includes(toolName)) return;
    const path = args['path'];
    if (typeof path !== 'string') return;
    await this.queue(`${sessionId}/${runId}`, async () => {
      const m = await this.readManifest(dir);
      if (!m) return;
      const root = this.workspace.getWorkspacePath(agentId);
      let target: string;
      try {
        target = toPosix(
          relative(root, this.workspace.validatePath(agentId, path)),
        );
      } catch {
        return;
      }
      for (const e of m.entries) {
        if (e.path !== target && !e.path.startsWith(`${target}/`)) continue;
        e.afterHash =
          e.beforeHash === 'folder' ? 'gone' : await hashOf(join(root, e.path));
      }
      await this.writeManifest(dir, m);
    });
  }

  private async manifests(sessionId: string): Promise<CheckpointManifest[]> {
    if (!SAFE_ID.test(sessionId)) return [];
    const dir = join(this.baseDir, sessionId);
    const runs = await readdir(dir).catch(() => [] as string[]);
    const all = await Promise.all(
      runs.map((r) => this.readManifest(join(dir, r))),
    );
    return all
      .filter((m): m is CheckpointManifest => Boolean(m))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  private async prune(sessionId: string) {
    const all = await this.manifests(sessionId);
    const excess = all.length - (CHECKPOINT_LIMITS.maxRunsPerSession - 1);
    for (const m of all.slice(0, Math.max(0, excess))) {
      const dir = this.runDir(sessionId, m.runId);
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  }

  /** Replies in this chat that changed files, oldest first. */
  async list(sessionId: string): Promise<RunCheckpointSummary[]> {
    return (await this.manifests(sessionId)).flatMap((m) => {
      const files = m.entries.flatMap((e) => changeOf(e) ?? []);
      return files.length
        ? [
            {
              runId: m.runId,
              createdAt: m.createdAt,
              files,
              ...(m.undoneAt ? { undoneAt: m.undoneAt } : {}),
            },
          ]
        : [];
    });
  }

  /**
   * Puts the reply's files back as they were before it. Files changed again
   * since are reported as conflicts and nothing is touched, unless force.
   */
  async undo(
    sessionId: string,
    runId: string,
    force = false,
  ): Promise<UndoCheckpointResult> {
    const dir = this.runDir(sessionId, runId);
    if (!dir) return { ok: false, error: 'Unknown checkpoint.' };
    return this.queue(`${sessionId}/${runId}`, async () => {
      const m = await this.readManifest(dir);
      if (!m) return { ok: false, error: 'Unknown checkpoint.' };
      if (m.undoneAt) return { ok: false, error: 'Already undone.' };
      const root = this.workspace.getWorkspacePath(m.agentId);
      const changed = m.entries.filter((e) => changeOf(e));
      const restorable = changed.filter((e) => !e.tooLarge);
      if (!force) {
        const conflicts: string[] = [];
        for (const e of restorable) {
          if ((await hashOf(join(root, e.path))) !== e.afterHash) {
            conflicts.push(e.path);
          }
        }
        if (conflicts.length) return { ok: false, conflicts };
      }
      const restored: string[] = [];
      for (const e of restorable) {
        let abs: string;
        try {
          abs = this.workspace.validatePath(m.agentId, e.path);
        } catch {
          continue;
        }
        if (e.blob) {
          await mkdir(dirname(abs), { recursive: true });
          await writeFile(abs, await readFile(join(dir, e.blob)));
        } else {
          await unlink(abs).catch(() => undefined);
        }
        restored.push(e.path);
      }
      m.undoneAt = new Date().toISOString();
      await this.writeManifest(dir, m);
      log.info('Undid reply changes', {
        sessionId,
        runId,
        files: restored.length,
      });
      return {
        ok: true,
        restored,
        skipped: changed.filter((e) => e.tooLarge).map((e) => e.path),
      };
    });
  }

  /**
   * A note for the agent's next reply listing files the person put back
   * since, so it doesn't build on changes that are gone. Given once.
   */
  async takeUndoNotice(sessionId: string): Promise<string | undefined> {
    const pending = (await this.manifests(sessionId)).filter(
      (m) => m.undoneAt && !m.undoNoticeSent,
    );
    if (!pending.length) return undefined;
    const paths = new Set<string>();
    for (const m of pending) {
      for (const e of m.entries)
        if (changeOf(e) && !e.tooLarge) paths.add(e.path);
      m.undoNoticeSent = true;
      const dir = this.runDir(sessionId, m.runId);
      if (dir) await this.writeManifest(dir, m);
    }
    return paths.size
      ? `[CHANGES_UNDONE]\nThe person undid file changes you made earlier in this chat. These files are back to how they were before those changes: ${[...paths].join(', ')}. Read them again before relying on their contents.`
      : undefined;
  }

  async deleteSession(sessionId: string): Promise<void> {
    if (!SAFE_ID.test(sessionId)) return;
    await rm(join(this.baseDir, sessionId), { recursive: true, force: true });
  }
}
