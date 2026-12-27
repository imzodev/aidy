import { For, Show, createSignal } from 'solid-js';
import {
  googleRedirect,
  type McpAccountSetupProps,
} from '@aidyagent/shared-types';
import { CopyableValue } from './CopyableValue';

/**
 * Creates the OAuth client and turns on the APIs in one form. Such a client
 * works for the Google account that made it, without a review by Google.
 */
const GOOGLE_SETUP_URL =
  'https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=web&isAgent=true';
const GOOGLE_GUIDE_URL =
  'https://developers.google.com/workspace/guides/configure-mcp-servers';
/** Opens the list of app registrations. */
const MICROSOFT_SETUP_URL = 'https://go.microsoft.com/fwlink/?linkid=2083908';

const inputClass =
  'w-full px-3 py-2 border border-gray-200 dark:border-gray-700 rounded-lg bg-white dark:bg-gray-900 text-xs text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary font-mono';
const linkClass = 'text-primary underline hover:no-underline';

/** Sets up a Google or Microsoft app, which is only needed once. */
export function McpAccountSetup(props: McpAccountSetupProps) {
  const [clientId, setClientId] = createSignal('');
  const [clientSecret, setClientSecret] = createSignal('');
  const [picked, setPicked] = createSignal([props.picked.id]);
  const isGoogle = () => props.account === 'google';
  const redirect = () => googleRedirect(props.origin);

  const toggle = (id: string) =>
    setPicked((ids) =>
      ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id],
    );
  const ready = () =>
    picked().length > 0 &&
    clientId().trim() !== '' &&
    (!isGoogle() || clientSecret().trim() !== '');

  const submit = (event: Event) => {
    event.preventDefault();
    if (!ready() || props.connecting) return;
    props.onConnect({
      entries: props.entries.filter((entry) => picked().includes(entry.id)),
      clientId: clientId().trim(),
      ...(isGoogle() && { clientSecret: clientSecret().trim() }),
    });
  };

  const clientIdInput = (label: string) => (
    <input
      type="text"
      aria-label={label}
      placeholder={label}
      value={clientId()}
      onInput={(e) => setClientId(e.currentTarget.value)}
      class={inputClass}
    />
  );

  return (
    <form onSubmit={submit} class="space-y-4 text-sm">
      <button
        type="button"
        onClick={props.onBack}
        class="text-xs text-primary hover:underline"
      >
        ← All integrations
      </button>
      <div>
        <h3 class="font-semibold text-gray-900 dark:text-gray-100">
          Set up {isGoogle() ? 'Google' : 'Outlook'}
        </h3>
        <p class="text-xs text-text-tertiary mt-0.5">
          {isGoogle()
            ? 'Only needed once, and takes about two minutes. After this, every Google app only needs a sign-in.'
            : 'Only needed once. After this, you only sign in.'}
        </p>
      </div>

      <ol class="list-decimal pl-5 space-y-4 text-gray-700 dark:text-gray-300">
        <Show
          when={isGoogle()}
          fallback={
            <>
              <li>
                <a
                  href={MICROSOFT_SETUP_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  class={linkClass}
                >
                  Open Microsoft's app registrations
                </a>{' '}
                and choose "New registration". Call it Aidy, and under
                "Supported account types" choose the option with any tenant and
                personal Microsoft accounts. Leave the redirect address empty.
              </li>
              <li>
                In the new app, open "Authentication", set "Allow public client
                flows" to Yes and save.
              </li>
              <li class="space-y-2">
                <p>
                  Copy the "Application (client) ID" from the app's overview:
                </p>
                {clientIdInput('Application (client) ID')}
              </li>
            </>
          }
        >
          <li>
            <a
              href={GOOGLE_SETUP_URL}
              target="_blank"
              rel="noopener noreferrer"
              class={linkClass}
            >
              Open Google's setup page
            </a>{' '}
            with the Google account you want to connect. Pick or create a
            project, call the client Aidy, and leave "Use this client for an
            AI-powered agent" ticked.
          </li>
          <li class="space-y-2">
            <p>
              Under "Authorized redirect URIs", choose "Add URI" and paste this:
            </p>
            <CopyableValue value={redirect().url} />
          </li>
          <li class="space-y-2">
            <p>Continue, then copy what Google shows you:</p>
            {clientIdInput('Client ID')}
            <input
              type="password"
              aria-label="Client secret"
              placeholder="Client secret"
              autocomplete="off"
              value={clientSecret()}
              onInput={(e) => setClientSecret(e.currentTarget.value)}
              class={inputClass}
            />
          </li>
          <li>
            <fieldset>
              <legend>Choose what your agents may use:</legend>
              <div class="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
                <For each={props.entries}>
                  {(entry) => (
                    <label class="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={picked().includes(entry.id)}
                        onChange={() => toggle(entry.id)}
                      />
                      {entry.name}
                    </label>
                  )}
                </For>
              </div>
            </fieldset>
          </li>
        </Show>
      </ol>

      <button
        type="submit"
        disabled={!ready() || props.connecting}
        class="w-full px-3 py-2 text-sm text-white bg-primary rounded-lg hover:bg-primary/90 disabled:opacity-50 transition-colors"
      >
        {props.connecting
          ? 'Connecting…'
          : `Save and sign in with ${isGoogle() ? 'Google' : 'Microsoft'}`}
      </button>
      <Show when={isGoogle()}>
        <p class="text-xs text-text-tertiary">
          This works for the Google account that did the setup. To let other
          people sign in with theirs,{' '}
          <a
            href={GOOGLE_GUIDE_URL}
            target="_blank"
            rel="noopener noreferrer"
            class={linkClass}
          >
            create the client by hand
          </a>{' '}
          and paste it here.
        </p>
      </Show>
    </form>
  );
}
