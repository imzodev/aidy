import { For, Show, createSignal } from 'solid-js';
import { ChevronDown, ChevronRight, FileDiff, Undo2 } from 'lucide-solid';
import type {
  CheckpointChange,
  ReplyChangesBarProps,
} from '@aidyagent/shared-types';

const CHANGE_LABEL: Record<CheckpointChange, string> = {
  created: 'new',
  modified: 'edited',
  deleted: 'deleted',
};

/**
 * Under a reply whose agent changed files: how many, which ones, and a way
 * to put them all back as they were before the reply.
 */
export function ReplyChangesBar(props: ReplyChangesBarProps) {
  const [open, setOpen] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [conflicts, setConflicts] = createSignal<string[]>([]);
  const [error, setError] = createSignal<string | null>(null);
  const [note, setNote] = createSignal<string | null>(null);

  const files = () => props.checkpoint.files;
  const undone = () => Boolean(props.checkpoint.undoneAt);

  const undo = async (force: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const result = await props.onUndo(force);
      if (result.ok) {
        setConflicts([]);
        setNote(
          result.skipped.length
            ? `Couldn't put back ${result.skipped.join(', ')} (too large to keep a copy).`
            : null,
        );
      } else if (result.conflicts?.length) {
        setConflicts(result.conflicts);
        setOpen(true);
      } else {
        setError(result.error ?? "Couldn't undo.");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      class="ml-10 mt-1 mb-2 text-xs text-text-tertiary"
      data-testid="reply-changes"
    >
      <div class="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          class="inline-flex items-center gap-1 hover:text-text-primary"
          onClick={() => setOpen(!open())}
          aria-expanded={open()}
        >
          <Show when={open()} fallback={<ChevronRight class="w-3 h-3" />}>
            <ChevronDown class="w-3 h-3" />
          </Show>
          <FileDiff class="w-3.5 h-3.5" />
          <span>
            {undone() ? 'Undid changes to' : 'Changed'} {files().length} file
            {files().length === 1 ? '' : 's'}
          </span>
        </button>
        <Show when={!undone()}>
          <button
            type="button"
            class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-gray-100 dark:hover:bg-gray-700 hover:text-text-primary disabled:opacity-50"
            disabled={busy()}
            onClick={() => void undo(false)}
            title="Put these files back as they were before this reply"
          >
            <Undo2 class="w-3.5 h-3.5" />
            <span>{busy() ? 'Undoing…' : 'Undo'}</span>
          </button>
        </Show>
      </div>

      <Show when={conflicts().length > 0 && !undone()}>
        <div class="mt-1 text-amber-700 dark:text-amber-400">
          {conflicts().join(', ')} {conflicts().length === 1 ? 'has' : 'have'}{' '}
          changed since this reply. Undoing puts back the earlier version and
          loses those later changes.{' '}
          <button
            type="button"
            class="underline disabled:opacity-50"
            disabled={busy()}
            onClick={() => void undo(true)}
          >
            Undo anyway
          </button>
        </div>
      </Show>
      <Show when={error()}>
        <div class="mt-1 text-red-600 dark:text-red-400">{error()}</div>
      </Show>
      <Show when={note()}>
        <div class="mt-1">{note()}</div>
      </Show>

      <Show when={open()}>
        <ul class="mt-1 ml-4 space-y-0.5 font-mono">
          <For each={files()}>
            {(f) => (
              <li>
                {f.path}{' '}
                <span class="font-sans text-text-tertiary">
                  ({CHANGE_LABEL[f.change]}
                  {f.restorable ? '' : ', too large to undo'})
                </span>
              </li>
            )}
          </For>
        </ul>
        <Show when={!undone()}>
          <p class="mt-1 ml-4">
            Changes made by shell commands aren't included.
          </p>
        </Show>
      </Show>
    </div>
  );
}
