import {
  For,
  Show,
  createEffect,
  createSignal,
  on,
  onCleanup,
  type JSX,
} from 'solid-js';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Hand,
  Keyboard,
  Loader2,
  RotateCw,
  Undo2,
  X,
} from 'lucide-solid';
import {
  BROWSER_SIZE,
  type BrowserLiveConnection,
  type BrowserLiveInput,
  type BrowserLiveState,
  type BrowserLiveViewProps,
  type BrowserScreenHandle,
} from '@aidyagent/shared-types';
import { connectToBrowser } from '../../lib/api-browser';
import { BrowserOverlay } from './BrowserOverlay';
import { BrowserScreen } from './BrowserScreen';

const RETRY_AFTER_MS = 1_500;
const RETRIES_MAX = 5;
/** On narrower screens the page is made to fit instead of scaled down. */
const PHONE_WIDTH = 700;
const PAGE_MIN = 280;

const iconButton =
  'flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg text-text-secondary hover:bg-fill hover:text-text-primary transition-colors disabled:opacity-40';
const mainButton =
  'flex h-8 flex-shrink-0 items-center gap-1.5 rounded-lg bg-primary px-2.5 text-sm font-medium text-white hover:bg-primary-hover transition-colors disabled:opacity-50';

function IconButton(props: {
  label: string;
  onClick: () => void;
  class?: string;
  disabled?: boolean;
  children: JSX.Element;
}) {
  return (
    <button
      type="button"
      title={props.label}
      aria-label={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
      class={`${iconButton} ${props.class ?? ''}`}
    >
      {props.children}
    </button>
  );
}

/** Shows an agent's browser live, and lets the person use it themselves. */
export function BrowserLiveView(props: BrowserLiveViewProps) {
  const [state, setState] = createSignal<BrowserLiveState>();
  const [problem, setProblem] = createSignal<string>();
  const [address, setAddress] = createSignal<string>();
  const [finishing, setFinishing] = createSignal(false);
  let connection: BrowserLiveConnection | undefined;
  let screen: BrowserScreenHandle | undefined;
  let frame: HTMLDivElement | undefined;
  let reconnect = () => {};

  const send = (input: BrowserLiveInput) => connection?.send(input);
  const inControl = () => state()?.control === 'you';

  const takeOver = () => {
    const width = frame?.clientWidth ?? 0;
    const height = frame?.clientHeight ?? 0;
    const isPhone = width > 0 && width < PHONE_WIDTH;
    send({
      type: 'take_over',
      ...(isPhone && {
        size: {
          width: Math.max(Math.round(width), PAGE_MIN),
          height: Math.max(Math.round(height), PAGE_MIN),
        },
      }),
    });
  };

  createEffect(
    on(
      () => props.browserId,
      (browserId) => {
        let left = false;
        let retries = 0;
        let retryTimer: number | undefined;
        // After a lost connection, the person goes on where they were.
        let wasInControl = false;

        const connect = async () => {
          let isFirst = true;
          try {
            const opened = await connectToBrowser(browserId, {
              onPicture: async (jpeg) => screen?.draw(jpeg),
              onState: (next) => {
                setState(next);
                if (isFirst) {
                  isFirst = false;
                  retries = 0;
                  setProblem(undefined);
                  if (wasInControl && next.control !== 'you') takeOver();
                }
                wasInControl = next.control === 'you';
              },
              onDisconnect: (reason) => {
                connection = undefined;
                if (reason === undefined && retries < RETRIES_MAX) {
                  retries += 1;
                  retryTimer = window.setTimeout(
                    () => void connect(),
                    RETRY_AFTER_MS,
                  );
                  return;
                }
                setState(undefined);
                setProblem(reason ?? 'The connection was lost.');
                if (reason !== undefined) props.onClosed?.(reason);
              },
            });
            if (left) opened.close();
            else connection = opened;
          } catch (err) {
            if (left) return;
            setState(undefined);
            setProblem(
              err instanceof Error ? err.message : "The browser didn't open",
            );
          }
        };

        reconnect = () => {
          retries = 0;
          setProblem(undefined);
          void connect();
        };
        setState(undefined);
        reconnect();
        onCleanup(() => {
          left = true;
          window.clearTimeout(retryTimer);
          connection?.close();
          connection = undefined;
        });
      },
    ),
  );

  const finish = async () => {
    setFinishing(true);
    try {
      await props.onDone?.();
    } catch (err) {
      setProblem(
        err instanceof Error ? err.message : "Couldn't tell the agent",
      );
    } finally {
      setFinishing(false);
    }
  };

  const openAddress = (event: SubmitEvent) => {
    event.preventDefault();
    const url = address()?.trim();
    if (url) send({ type: 'open', url });
    setAddress(undefined);
    screen?.focusKeyboard();
  };

  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <Show when={(state()?.tabs.length ?? 0) > 1}>
        <div
          role="tablist"
          aria-label="Tabs"
          class="flex flex-shrink-0 gap-1 overflow-x-auto px-2 pt-1.5"
        >
          <For each={state()?.tabs}>
            {(tab) => (
              <div
                class={`flex min-w-0 max-w-[180px] flex-shrink-0 items-center rounded-lg text-xs ${
                  tab.shown
                    ? 'bg-fill-strong text-text-primary'
                    : 'text-text-secondary hover:bg-fill'
                }`}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab.shown}
                  title={tab.url}
                  onClick={() => send({ type: 'show_tab', id: tab.id })}
                  class="min-w-0 truncate px-2.5 py-1.5"
                >
                  {tab.title || tab.url}
                </button>
                <Show when={inControl()}>
                  <button
                    type="button"
                    aria-label={`Close ${tab.title || tab.url}`}
                    onClick={() => send({ type: 'close_tab', id: tab.id })}
                    class="flex-shrink-0 rounded p-1 mr-0.5 hover:bg-fill"
                  >
                    <X class="h-3 w-3" />
                  </button>
                </Show>
              </div>
            )}
          </For>
        </div>
      </Show>

      <div class="flex flex-shrink-0 items-center gap-1 px-2 py-1.5">
        <Show when={inControl()}>
          <IconButton
            label="Back"
            onClick={() => send({ type: 'go', to: 'back' })}
          >
            <ArrowLeft class="h-4 w-4" />
          </IconButton>
          <IconButton
            label="Forward"
            class="hidden sm:flex"
            onClick={() => send({ type: 'go', to: 'forward' })}
          >
            <ArrowRight class="h-4 w-4" />
          </IconButton>
          <IconButton
            label="Reload"
            onClick={() => send({ type: 'go', to: 'reload' })}
          >
            <RotateCw class="h-4 w-4" />
          </IconButton>
        </Show>
        <form class="min-w-0 flex-1" onSubmit={openAddress}>
          <input
            type="text"
            inputmode="url"
            autocapitalize="off"
            autocomplete="off"
            spellcheck={false}
            aria-label="Address"
            readOnly={!inControl()}
            value={address() ?? shownAddress(state()?.url)}
            onFocus={(event) => {
              if (inControl()) event.currentTarget.select();
            }}
            onInput={(event) => setAddress(event.currentTarget.value)}
            onBlur={() => setAddress(undefined)}
            // Escape leaves the field, not the dialog around it.
            on:keydown={(event: KeyboardEvent) => {
              event.stopPropagation();
              if (event.key === 'Escape') screen?.focusKeyboard();
            }}
            class="h-8 w-full truncate rounded-lg bg-fill px-3 text-[16px] sm:text-[13px] text-text-primary"
          />
        </form>
        <Show
          when={inControl()}
          fallback={
            <button
              type="button"
              disabled={!state()}
              onClick={takeOver}
              title="Use the browser yourself. The agent waits meanwhile."
              aria-label="Take over"
              class={mainButton}
            >
              <Hand class="h-4 w-4" />
              <span class="hidden sm:inline">Take over</span>
            </button>
          }
        >
          <IconButton
            label="Keyboard"
            class="hidden [@media(pointer:coarse)]:flex"
            onClick={() => screen?.focusKeyboard()}
          >
            <Keyboard class="h-4 w-4" />
          </IconButton>
          <Show
            when={props.onDone}
            fallback={
              <button
                type="button"
                onClick={() => send({ type: 'hand_back' })}
                title="Let the agent use the browser again"
                aria-label="Hand back"
                class={mainButton}
              >
                <Undo2 class="h-4 w-4" />
                <span class="hidden sm:inline">Hand back</span>
              </button>
            }
          >
            <IconButton
              label="Hand back without finishing"
              onClick={() => send({ type: 'hand_back' })}
            >
              <Undo2 class="h-4 w-4" />
            </IconButton>
            <button
              type="button"
              disabled={finishing()}
              onClick={() => void finish()}
              title="Hand it back and tell the agent to continue"
              class={mainButton}
            >
              <Check class="h-4 w-4" />
              I'm done
            </button>
          </Show>
        </Show>
      </div>

      <Show when={state()?.waitingFor}>
        {(reason) => (
          <p class="flex-shrink-0 px-3 py-1.5 text-sm break-words bg-amber-50 dark:bg-amber-900/20 text-text-primary line-clamp-3">
            <span class="font-medium">The agent needs you:</span> {reason()}
          </p>
        )}
      </Show>
      <Show when={state()?.notice}>
        {(notice) => (
          <p
            role="status"
            class="flex-shrink-0 px-3 py-1.5 text-xs break-words bg-fill text-text-secondary"
          >
            {notice()}
          </p>
        )}
      </Show>

      <div
        ref={frame}
        class={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-gray-100 dark:bg-gray-950 ${
          inControl() ? 'ring-2 ring-inset ring-primary' : ''
        }`}
      >
        <BrowserScreen
          size={state()?.size ?? BROWSER_SIZE}
          active={inControl()}
          onReady={(handle) => {
            screen = handle;
          }}
          onInput={send}
        />
        <Show when={state()}>
          {(current) => <BrowserOverlay state={current()} onInput={send} />}
        </Show>
        <Show when={!state()}>
          <div class="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-sm text-text-secondary bg-gray-100 dark:bg-gray-950">
            <Show
              when={problem()}
              fallback={
                <>
                  <Loader2 class="h-5 w-5 animate-spin" />
                  <p>Opening the browser…</p>
                </>
              }
            >
              <p role="alert" class="max-w-md break-words">
                {problem()}
              </p>
              <button
                type="button"
                onClick={() => reconnect()}
                class={mainButton}
              >
                Open it again
              </button>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  );
}

const shownAddress = (url: string | undefined): string =>
  !url || url === 'about:blank' ? '' : url;
