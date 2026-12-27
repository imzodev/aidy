import { Show, createSignal, onCleanup } from 'solid-js';
import type { McpSignInDialogProps } from '@aidyagent/shared-types';
import { completeMcpOAuth, getMcpSignInCode } from '../../lib/api';
import { CopyableValue } from './CopyableValue';

const CHECK_EVERY_MS = 2_000;
const buttonClass =
  'px-4 py-2 text-sm rounded-lg disabled:opacity-50 transition-colors';
const primaryClass = `${buttonClass} text-white bg-primary hover:bg-primary/90`;
const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : 'Sign-in failed';

/** The part of a sign-in that happens in Aidy: a code, or an address. */
export function McpSignInDialog(props: McpSignInDialogProps) {
  const [error, setError] = createSignal<string>();
  const code = () =>
    props.signIn.kind === 'code' ? props.signIn.code : undefined;

  return (
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/25 dark:bg-black/50 backdrop-blur-[3px] animate-fade-in">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Sign in to ${props.signIn.serverName}`}
        class="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl ring-1 ring-black/5 dark:ring-white/10 animate-sheet-in w-full max-w-md mx-4 p-5 space-y-4 text-sm text-gray-700 dark:text-gray-300"
      >
        <h2 class="text-lg font-semibold text-gray-900 dark:text-gray-100">
          Sign in to {props.signIn.serverName}
        </h2>
        <Show
          when={code()}
          fallback={<PasteAddress onDone={props.onDone} onError={setError} />}
        >
          {(shown) => (
            <>
              <p>Type this code on Microsoft's page and sign in there:</p>
              <CopyableValue
                value={shown().userCode}
                class="text-2xl text-center tracking-widest"
              />
              <WaitForCode
                serverId={props.signIn.serverId}
                onDone={props.onDone}
                onError={setError}
              />
              <Show
                when={error()}
                fallback={
                  <>
                    <a
                      href={shown().verificationUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      class={`${primaryClass} block text-center`}
                    >
                      Open Microsoft's page
                    </a>
                    <p class="text-xs text-text-tertiary">
                      Waiting for you to sign in. Only type this code because
                      you started this sign-in yourself.
                    </p>
                  </>
                }
              >
                <button
                  type="button"
                  onClick={props.onRetry}
                  class={`${primaryClass} w-full`}
                >
                  Get a new code
                </button>
              </Show>
            </>
          )}
        </Show>
        <Show when={error()}>
          <p role="alert" class="text-red-600 dark:text-red-400">
            {error()}
          </p>
        </Show>
        <button
          type="button"
          onClick={props.onClose}
          class={`${buttonClass} w-full border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700`}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Asks the server until the person has typed the code. */
function WaitForCode(props: {
  serverId: string;
  onDone: () => void;
  onError: (error: string) => void;
}) {
  let timer: number | undefined;
  const check = async () => {
    // A failed request isn't a failed sign-in; the next one may get through.
    const now = await getMcpSignInCode(props.serverId).catch(() => undefined);
    if (stopped) return;
    if (now?.status === 'signed_in') return props.onDone();
    if (now?.status === 'failed' || now?.status === 'none') {
      return props.onError(now.error ?? 'This sign-in is no longer running.');
    }
    timer = window.setTimeout(() => void check(), CHECK_EVERY_MS);
  };
  let stopped = false;
  timer = window.setTimeout(() => void check(), CHECK_EVERY_MS);
  onCleanup(() => {
    stopped = true;
    window.clearTimeout(timer);
  });
  return null;
}

function PasteAddress(props: {
  onDone: (error?: string) => void;
  onError: (error: string | undefined) => void;
}) {
  const [address, setAddress] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const finish = async (event: Event) => {
    event.preventDefault();
    setBusy(true);
    props.onError(undefined);
    try {
      const result = await completeMcpOAuth(address().trim());
      props.onDone(result.error);
    } catch (err) {
      props.onError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void finish(e)} class="space-y-3">
      <ol class="list-decimal pl-5 space-y-2">
        <li>Sign in and allow access in the tab that opened.</li>
        <li>
          It ends on a page that can't be opened. That is expected: Google
          doesn't send people back to the address you use for Aidy.
        </li>
        <li>
          Copy the whole address of that page (it starts with http://localhost)
          and paste it here:
        </li>
      </ol>
      <input
        type="text"
        aria-label="Address of the last page"
        placeholder="http://localhost…"
        value={address()}
        onInput={(e) => setAddress(e.currentTarget.value)}
        class="w-full px-3 py-2 border border-gray-200 dark:border-gray-700 rounded-lg bg-white dark:bg-gray-900 text-xs text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary font-mono"
      />
      <button
        type="submit"
        disabled={!address().trim() || busy()}
        class={`${primaryClass} w-full`}
      >
        {busy() ? 'Finishing…' : 'Finish sign-in'}
      </button>
    </form>
  );
}
