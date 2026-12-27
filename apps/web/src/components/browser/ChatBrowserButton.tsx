import { Show, createSignal } from 'solid-js';
import { Globe } from 'lucide-solid';
import type { ChatBrowserButtonProps } from '@aidyagent/shared-types';
import {
  finishHandover,
  useBrowsers,
  useHandovers,
} from '../../lib/browsers-live';
import { BrowserDialog } from './BrowserDialog';

/** Opens the browser the chat's agent works in. Hidden while it uses none. */
export function ChatBrowserButton(props: ChatBrowserButtonProps) {
  const { overview } = useBrowsers();
  const handoverFor = useHandovers();
  const [openId, setOpenId] = createSignal<string | null>(null);

  const browser = () => {
    const { sessionId } = props;
    if (!sessionId) return undefined;
    return overview()?.browsers.find(
      (b) =>
        b.open && (b.onlyForChat === sessionId || b.chats.includes(sessionId)),
    );
  };
  const onDone = () => {
    const request = handoverFor(openId() ?? undefined);
    if (!request) return undefined;
    return async () => {
      await finishHandover(request);
      setOpenId(null);
    };
  };

  return (
    <>
      <Show when={browser()}>
        {(current) => (
          <button
            type="button"
            title="Watch the browser, or take over"
            aria-label="Browser"
            onClick={() => setOpenId(current().id)}
            class="relative inline-flex h-8 w-8 items-center justify-center rounded-lg text-text-tertiary hover:text-text-primary hover:bg-fill transition-colors"
          >
            <Globe class="w-[17px] h-[17px]" stroke-width={1.75} />
            <Show when={current().waitingFor}>
              <span class="absolute right-1 top-1 h-2 w-2 rounded-full bg-amber-500" />
            </Show>
          </button>
        )}
      </Show>
      <BrowserDialog
        browserId={openId()}
        title={`${browser()?.agentName ?? 'Agent'}'s browser`}
        onDone={onDone()}
        onClose={() => setOpenId(null)}
      />
    </>
  );
}
