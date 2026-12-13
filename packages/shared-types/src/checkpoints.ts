/**
 * Edit checkpoints: before an agent's file tools change a file, a copy of it
 * is kept, so everything one reply changed can be put back.
 */

/** File tools whose changes are captured. */
export const CHECKPOINTED_TOOLS = [
  'code_edit',
  'workspace_write',
  'workspace_delete',
] as const;

export const CHECKPOINT_LIMITS = {
  /** Larger files are noted but not copied, so they can't be undone. */
  maxFileBytes: 5 * 1024 * 1024,
  /** A deleted folder with more files than this isn't copied. */
  maxFolderFiles: 500,
  /** Older replies' checkpoints in a chat are dropped past this many. */
  maxRunsPerSession: 30,
} as const;

/** Content hash marking a file that doesn't exist. */
export const CHECKPOINT_ABSENT = 'absent';

/** One file as it was before the reply touched it (stored on disk). */
export interface CheckpointEntry {
  /** Workspace-relative path with forward slashes. */
  path: string;
  /** Hash before the reply's first change, or CHECKPOINT_ABSENT. */
  beforeHash: string;
  /** Hash after the reply's last change, or CHECKPOINT_ABSENT. */
  afterHash: string;
  /** File holding the original content, when it existed and was copied. */
  blob?: string;
  /** Too large (or in too large a folder) to keep a copy of. */
  tooLarge?: boolean;
}

/** Everything one reply (run) changed in an agent's workspace. */
export interface CheckpointManifest {
  sessionId: string;
  runId: string;
  agentId: string;
  createdAt: string;
  entries: CheckpointEntry[];
  undoneAt?: string;
  /** Whether the agent has been told about the undo yet. */
  undoNoticeSent?: boolean;
}

export type CheckpointChange = 'created' | 'modified' | 'deleted';

export interface CheckpointFile {
  path: string;
  change: CheckpointChange;
  /** False when the original was too large to keep. */
  restorable: boolean;
}

/** What the chat shows under a reply that changed files. */
export interface RunCheckpointSummary {
  runId: string;
  createdAt: string;
  files: CheckpointFile[];
  undoneAt?: string;
}

export type UndoCheckpointResult =
  | { ok: true; restored: string[]; skipped: string[] }
  | {
      ok: false;
      /** Files changed again since this reply; undo with force to overwrite. */
      conflicts?: string[];
      error?: string;
    };

/** The "Changed N files · Undo" bar under a reply in the chat. */
export interface ReplyChangesBarProps {
  checkpoint: RunCheckpointSummary;
  onUndo: (force: boolean) => Promise<UndoCheckpointResult>;
}
