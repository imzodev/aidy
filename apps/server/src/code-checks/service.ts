import {
  CODE_CHECK_KINDS,
  type AgentCodeChecks,
  type CodeCheckArgs,
  type CodeCheckCommand,
  type CodeCheckKind,
  type CodeCheckResult,
} from '@aidyagent/shared-types';
import type { ExecService } from '../exec/service.js';
import type { WorkspaceService } from '../workspace/service.js';
import { codeChecksKey, resolveCodeChecks } from './detect.js';
import { runCodeChecks } from './run.js';

/** Tools whose success means files in the workspace changed. */
const EDIT_TOOLS = new Set(['code_edit', 'workspace_write']);

export const CODE_CHECK_TOOL = 'code_check';

const isKind = (v: unknown): v is CodeCheckKind =>
  typeof v === 'string' && (CODE_CHECK_KINDS as readonly string[]).includes(v);

/**
 * Finds and runs a project's checks, and remembers per chat which files the
 * agent changed and whether it checked them since.
 */
export class CodeCheckService {
  private readonly changed = new Map<string, Set<string>>();
  /** Chats with changes made after their last check. */
  private readonly unchecked = new Set<string>();

  constructor(
    private readonly exec: ExecService,
    private readonly workspace: WorkspaceService,
    private readonly getConfig: (
      agentId: string,
    ) => AgentCodeChecks | undefined,
  ) {}

  /** Notes a successful tool call; returns true if it changed files. */
  recordToolCall(
    sessionId: string,
    toolName: string,
    args: Record<string, unknown>,
  ): boolean {
    if (toolName === CODE_CHECK_TOOL) {
      this.unchecked.delete(sessionId);
      return false;
    }
    if (!EDIT_TOOLS.has(toolName) || typeof args.path !== 'string') {
      return false;
    }
    const set = this.changed.get(sessionId) ?? new Set<string>();
    set.add(args.path);
    this.changed.set(sessionId, set);
    this.unchecked.add(sessionId);
    return true;
  }

  /** True when the chat changed files after its last check. */
  hasUncheckedChanges(sessionId: string): boolean {
    return this.unchecked.has(sessionId);
  }

  config(agentId: string): AgentCodeChecks | undefined {
    return this.getConfig(agentId);
  }

  /**
   * The commands a code_check call would run. Without a path, the projects
   * of the files changed in this chat (or the workspace root).
   */
  resolve(
    agentId: string,
    sessionId: string | undefined,
    args: CodeCheckArgs,
  ): CodeCheckCommand[] {
    const include: CodeCheckKind[] = args.include?.length
      ? args.include
      : ['typecheck', 'lint'];
    const paths = args.path
      ? [args.path]
      : [...(sessionId ? (this.changed.get(sessionId) ?? []) : [])];
    return resolveCodeChecks({
      workspaceRoot: this.workspace.getWorkspacePath(agentId),
      paths,
      config: this.getConfig(agentId),
      include,
    });
  }

  /** Approval identity of what a code_check call would run. */
  approvalKey(
    agentId: string,
    sessionId: string | undefined,
    args: Record<string, unknown>,
  ): string {
    return codeChecksKey(
      this.resolve(agentId, sessionId, parseCodeCheckArgs(args)),
    );
  }

  async run(
    agentId: string,
    sessionId: string | undefined,
    commands: readonly CodeCheckCommand[],
    signal?: AbortSignal,
  ): Promise<CodeCheckResult[]> {
    await this.workspace.ensureWorkspace(agentId);
    const results = await runCodeChecks(
      this.exec,
      this.workspace.getWorkspacePath(agentId),
      commands,
      signal,
    );
    if (sessionId) this.unchecked.delete(sessionId);
    return results;
  }
}

/** Reads model-written code_check arguments, dropping anything invalid. */
export function parseCodeCheckArgs(
  args: Record<string, unknown>,
): CodeCheckArgs {
  const include = Array.isArray(args.include)
    ? args.include.filter(isKind)
    : [];
  return {
    ...(typeof args.path === 'string' && args.path.trim()
      ? { path: args.path.trim() }
      : {}),
    ...(include.length ? { include } : {}),
  };
}
