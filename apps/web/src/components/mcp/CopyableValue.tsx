import { Show, createSignal } from 'solid-js';

/** A value to copy to another page. */
export function CopyableValue(props: { value: string; class?: string }) {
  const [copied, setCopied] = createSignal(false);
  const copy = async () => {
    await navigator.clipboard.writeText(props.value);
    setCopied(true);
  };
  return (
    <div class="flex items-center gap-2">
      {/* One click selects it all: browsers only allow the button on https. */}
      <code
        class={`flex-1 min-w-0 select-all break-all p-2 bg-gray-100 dark:bg-gray-900 rounded font-mono text-gray-900 dark:text-gray-100 ${props.class ?? 'text-xs'}`}
      >
        {props.value}
      </code>
      <Show when={navigator.clipboard}>
        <button
          type="button"
          onClick={() => void copy()}
          class="flex-shrink-0 px-3 py-1.5 text-xs text-gray-600 dark:text-gray-300 border border-gray-200 dark:border-gray-700 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700"
        >
          {copied() ? 'Copied' : 'Copy'}
        </button>
      </Show>
    </div>
  );
}
