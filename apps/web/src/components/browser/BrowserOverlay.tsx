import { For, Show, createSignal, onMount } from 'solid-js';
import type {
  BrowserDialogDto,
  BrowserOverlayProps,
} from '@aidyagent/shared-types';

const buttonClass =
  'rounded-lg px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-50';

function PageQuestion(props: {
  dialog: BrowserDialogDto;
  canAnswer: boolean;
  onAnswer: (accept: boolean, text?: string) => void;
}) {
  const [text, setText] = createSignal(props.dialog.defaultValue);
  let form: HTMLFormElement | undefined;
  onMount(() => {
    const [first] = props.canAnswer
      ? (form?.querySelectorAll<HTMLElement>('input, [type="submit"]') ?? [])
      : [];
    first?.focus();
  });
  const accept = () =>
    props.dialog.kind === 'prompt'
      ? props.onAnswer(true, text())
      : props.onAnswer(true);
  return (
    <form
      ref={form}
      role="alertdialog"
      aria-label="The page asks"
      class="w-full max-w-sm rounded-xl bg-white dark:bg-gray-800 p-4 shadow-2xl"
      onSubmit={(event) => {
        event.preventDefault();
        if (props.canAnswer) accept();
      }}
      // Escape answers the page, and doesn't close the dialog around it.
      on:keydown={(event: KeyboardEvent) => {
        event.stopPropagation();
        if (event.key === 'Escape' && props.canAnswer) props.onAnswer(false);
      }}
    >
      <p class="max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-sm text-text-primary">
        {props.dialog.kind === 'beforeunload'
          ? 'Leave this page? Changes may not be saved.'
          : props.dialog.message}
      </p>
      <Show when={props.dialog.kind === 'prompt'}>
        <input
          type="text"
          aria-label="Answer"
          value={text()}
          disabled={!props.canAnswer}
          onInput={(event) => setText(event.currentTarget.value)}
          class="mt-3 w-full rounded-lg bg-fill px-3 py-2 text-[16px] sm:text-sm text-text-primary"
        />
      </Show>
      <div class="mt-3 flex justify-end gap-2">
        <Show when={props.dialog.kind !== 'alert'}>
          <button
            type="button"
            disabled={!props.canAnswer}
            onClick={() => props.onAnswer(false)}
            class={`${buttonClass} bg-fill hover:bg-fill-strong text-text-primary`}
          >
            Cancel
          </button>
        </Show>
        <button
          type="submit"
          disabled={!props.canAnswer}
          class={`${buttonClass} bg-primary hover:bg-primary-hover text-white`}
        >
          OK
        </button>
      </div>
    </form>
  );
}

/**
 * What Chromium draws outside of the page, so the picture doesn't have it:
 * questions the page asks, and the entries of a dropdown.
 */
export function BrowserOverlay(props: BrowserOverlayProps) {
  const canAnswer = () => props.state.control === 'you';
  const background =
    'absolute inset-0 z-10 flex items-center justify-center bg-black/30 p-4';
  return (
    <>
      <Show when={props.state.dialog} keyed>
        {(dialog) => (
          <div class={background}>
            <PageQuestion
              dialog={dialog}
              canAnswer={canAnswer()}
              onAnswer={(accept, text) =>
                props.onInput({ type: 'answer_dialog', accept, text })
              }
            />
          </div>
        )}
      </Show>
      <Show when={canAnswer() && props.state.options}>
        {(options) => (
          <div
            class={background}
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                props.onInput({ type: 'choose', index: null });
              }
            }}
          >
            <ul
              role="listbox"
              aria-label="Choose an entry"
              class="max-h-full w-full max-w-sm overflow-y-auto rounded-xl bg-white dark:bg-gray-800 p-1 shadow-2xl"
            >
              <For each={options()}>
                {(option, index) => (
                  <li role="option" aria-selected={option.selected}>
                    <button
                      type="button"
                      disabled={option.disabled}
                      onClick={() =>
                        props.onInput({ type: 'choose', index: index() })
                      }
                      class={`w-full rounded-lg px-3 py-2 text-left text-sm break-words disabled:opacity-40 ${
                        option.selected
                          ? 'bg-primary text-white'
                          : 'text-text-primary hover:bg-fill'
                      }`}
                    >
                      {option.label || ' '}
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </div>
        )}
      </Show>
    </>
  );
}
