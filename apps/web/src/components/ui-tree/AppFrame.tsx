import { onCleanup, onMount } from 'solid-js';
import { Puzzle, X } from 'lucide-solid';
import type { AppFrameProps } from '@aidyagent/shared-types';
import { appFrameHeight, buildAppDocument } from '../../lib/app-document';

/**
 * Hosts an agent-written app in a sandboxed, network-less iframe. The frame
 * has an opaque origin, so messages are trusted by `event.source` plus a
 * per-instance nonce, the same approach the addon host uses.
 */
export function AppFrame(props: AppFrameProps) {
  let frame: HTMLIFrameElement | undefined;
  const nonce = crypto.randomUUID();
  const dark = () => document.documentElement.classList.contains('dark');

  const onMessage = (event: MessageEvent) => {
    if (event.source !== frame?.contentWindow) return;
    const msg: unknown = event.data;
    if (typeof msg !== 'object' || msg === null) return;
    const { type, nonce: got, data } = msg as Record<string, unknown>;
    if (type !== 'AIDY_APP_SUBMIT' || got !== nonce) return;
    props.onSubmit(data);
  };

  onMount(() => window.addEventListener('message', onMessage));
  onCleanup(() => window.removeEventListener('message', onMessage));

  return (
    <div class="mx-4 my-2 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-lg ring-1 ring-gray-900/5 overflow-hidden">
      <div class="flex items-start justify-between px-4 pt-3 pb-1">
        <p class="text-sm font-semibold text-text-primary">
          {props.spec.title ?? props.spec.id}
        </p>
        <div class="flex items-center gap-1">
          {props.onSave && (
            <button
              type="button"
              onClick={() => props.onSave?.()}
              class="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-text-secondary hover:text-text-primary hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
              title="Ask the agent to keep this as a permanent addon"
            >
              <Puzzle class="w-3.5 h-3.5" />
              Save as addon
            </button>
          )}
          {props.onDismiss && (
            <button
              type="button"
              onClick={() => props.onDismiss?.()}
              class="flex-shrink-0 p-1 rounded text-text-tertiary hover:text-text-primary hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
              aria-label="Dismiss"
            >
              <X class="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
      <iframe
        ref={frame}
        title={props.spec.title ?? props.spec.id}
        sandbox="allow-scripts"
        referrerpolicy="no-referrer"
        srcdoc={buildAppDocument(props.spec, nonce, dark())}
        class="block w-full border-0"
        style={{ height: `${appFrameHeight(props.spec)}px` }}
      />
    </div>
  );
}
