import { For, Match, Show, Switch, createSignal } from 'solid-js';
import { Download, Globe, Loader2, LogOut, Power } from 'lucide-solid';
import type { BrowserDto, BrowserInstallStatus } from '@aidyagent/shared-types';
import {
  closeBrowser,
  forgetBrowser,
  installBrowser,
} from '../../lib/api-browser';
import {
  finishHandover,
  refreshBrowsers,
  useBrowsers,
  useHandovers,
} from '../../lib/browsers-live';
import { BrowserDialog } from '../browser/BrowserDialog';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Layout } from './Layout';

const secondaryButton =
  'inline-flex h-8 items-center gap-1.5 rounded-lg bg-fill px-2.5 text-sm font-medium text-text-primary hover:bg-fill-strong transition-colors disabled:opacity-50';

function InstallNotice(props: {
  status: BrowserInstallStatus;
  onInstall: () => void;
}) {
  return (
    <div class="mb-4 flex flex-wrap items-center gap-3 rounded-xl bg-white dark:bg-gray-800 px-4 py-3 text-sm text-text-secondary ring-1 ring-black/5 dark:ring-white/10">
      <Switch>
        <Match when={props.status.state === 'installing'}>
          <Loader2 class="h-4 w-4 animate-spin" />
          <p>Downloading the browser. This takes a minute or two.</p>
        </Match>
        <Match when={props.status.state !== 'installing'}>
          <p class="min-w-0 flex-1 break-words">
            <Show
              when={props.status.state === 'failed'}
              fallback="The browser isn't on this machine yet. It's downloaded the first time an agent needs it (about 200 MB)."
            >
              {props.status.error}
            </Show>
          </p>
          <button
            type="button"
            class={secondaryButton}
            onClick={() => props.onInstall()}
          >
            <Download class="h-4 w-4" />
            {props.status.state === 'failed' ? 'Try again' : 'Download now'}
          </button>
        </Match>
      </Switch>
    </div>
  );
}

function BrowserRow(props: {
  browser: BrowserDto;
  onOpen: () => void;
  onClose: () => void;
  onForget: () => void;
}) {
  const doing = () => {
    const { browser } = props;
    if (browser.personInControl) return 'A person is using it; the agent waits';
    if (!browser.open)
      return browser.url ? `Closed · ${browser.url}` : 'Closed';
    return [browser.title, browser.url].filter(Boolean).join(' · ') || 'Open';
  };
  return (
    <li class="flex items-center gap-3 px-4 py-3">
      <span
        class={`h-2 w-2 flex-shrink-0 rounded-full ${
          props.browser.waitingFor
            ? 'bg-amber-500'
            : props.browser.open
              ? 'bg-green-500'
              : 'bg-gray-300 dark:bg-gray-600'
        }`}
      />
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-medium text-text-primary">
          {props.browser.agentName}
          <Show when={props.browser.onlyForChat}>
            <span class="font-normal text-text-tertiary">
              {' '}
              · clean browser for one chat
            </span>
          </Show>
        </p>
        <Show
          when={props.browser.waitingFor}
          fallback={
            <p class="truncate text-xs text-text-tertiary">{doing()}</p>
          }
        >
          {(reason) => (
            <p class="text-xs text-amber-700 dark:text-amber-400 break-words">
              Needs you: {reason()}
            </p>
          )}
        </Show>
      </div>
      <div class="flex flex-shrink-0 items-center gap-1.5">
        <button type="button" class={secondaryButton} onClick={props.onOpen}>
          {props.browser.open ? 'Watch' : 'Open'}
        </button>
        <Show when={props.browser.open}>
          <button
            type="button"
            title="Close the browser"
            aria-label={`Close the browser of ${props.browser.agentName}`}
            class={secondaryButton}
            onClick={props.onClose}
          >
            <Power class="h-4 w-4" />
          </button>
        </Show>
        <Show when={!props.browser.onlyForChat}>
          <button
            type="button"
            title="Sign out of everything"
            aria-label={`Sign the browser of ${props.browser.agentName} out of everything`}
            class={secondaryButton}
            onClick={props.onForget}
          >
            <LogOut class="h-4 w-4" />
          </button>
        </Show>
      </div>
    </li>
  );
}

/** The browsers agents work in: watch them, take over, sign them out. */
export function BrowserPage() {
  const { overview, error } = useBrowsers();
  const handoverFor = useHandovers();
  const [openId, setOpenId] = createSignal<string | null>(null);
  const [toForget, setToForget] = createSignal<BrowserDto | null>(null);
  const [isPending, setIsPending] = createSignal(false);
  const [actionError, setActionError] = createSignal<string>();

  const run = async (action: () => Promise<void>) => {
    setIsPending(true);
    setActionError(undefined);
    try {
      await action();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "That didn't work");
    } finally {
      setIsPending(false);
      refreshBrowsers();
    }
  };
  const opened = () => overview()?.browsers.find((b) => b.id === openId());
  const onDone = () => {
    const request = handoverFor(openId() ?? undefined);
    if (!request) return undefined;
    return async () => {
      await finishHandover(request);
      setOpenId(null);
    };
  };

  return (
    <Layout
      title="Browser"
      description="Watch your agents browse, and take over when a page needs you."
    >
      <Show when={actionError() ?? (overview() ? undefined : error())}>
        {(message) => (
          <p
            role="alert"
            class="mb-4 text-sm text-red-600 dark:text-red-400 break-words"
          >
            {message()}
          </p>
        )}
      </Show>
      <Show when={overview()}>
        {(loaded) => (
          <>
            <Show when={loaded().install.state !== 'ready'}>
              <InstallNotice
                status={loaded().install}
                onInstall={() => void run(installBrowser)}
              />
            </Show>
            <Show
              when={loaded().browsers.length > 0}
              fallback={
                <div class="py-16 text-center text-sm text-text-tertiary">
                  <Globe class="mx-auto mb-3 h-8 w-8" stroke-width={1.5} />
                  <p>No agent uses the browser yet.</p>
                  <p class="mt-1">
                    Turn on "Playwright Browser" for an agent under Agents → MCP
                    servers.
                  </p>
                </div>
              }
            >
              <ul class="divide-y divide-gray-100 dark:divide-gray-700 rounded-xl bg-white dark:bg-gray-800 ring-1 ring-black/5 dark:ring-white/10">
                <For each={loaded().browsers}>
                  {(browser) => (
                    <BrowserRow
                      browser={browser}
                      onOpen={() => setOpenId(browser.id)}
                      onClose={() => void run(() => closeBrowser(browser.id))}
                      onForget={() => setToForget(browser)}
                    />
                  )}
                </For>
              </ul>
              <p class="mt-3 hidden text-xs text-text-tertiary sm:block">
                An agent's browser stays signed in to the sites you sign it in
                to. Chats with customers and private chats get a clean one
                without those sign-ins.
              </p>
            </Show>
          </>
        )}
      </Show>

      <BrowserDialog
        browserId={openId()}
        title={`${opened()?.agentName ?? 'Agent'}'s browser`}
        onDone={onDone()}
        onClose={() => {
          setOpenId(null);
          refreshBrowsers();
        }}
      />
      <ConfirmDialog
        isOpen={toForget() !== null}
        title="Sign out of everything?"
        body={
          <p>
            This closes the browser of <strong>{toForget()?.agentName}</strong>{' '}
            and deletes its sign-ins, cookies and history. Files it downloaded
            stay in the agent's workspace.
          </p>
        }
        tone="danger"
        confirmLabel="Sign out"
        isPending={isPending()}
        onConfirm={() => {
          const browser = toForget();
          if (!browser) return;
          void run(() => forgetBrowser(browser.id)).then(() =>
            setToForget(null),
          );
        }}
        onCancel={() => setToForget(null)}
      />
    </Layout>
  );
}
