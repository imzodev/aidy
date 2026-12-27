import { For, Show, createSignal } from 'solid-js';
import { ShieldCheck } from 'lucide-solid';
import type {
  ApprovalDecision,
  ApprovalRequestCardProps,
} from '@aidyagent/shared-types';

const buttonClass =
  'rounded-lg px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed';

/**
 * A tool call waiting for the person: what it does, with which arguments, and
 * the buttons to answer. The arguments are shown as plain text, since an agent
 * wrote them.
 */
export function ApprovalRequestCard(props: ApprovalRequestCardProps) {
  const [answering, setAnswering] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const answer = async (decision: ApprovalDecision, option?: string) => {
    setAnswering(true);
    setError(null);
    try {
      await (option === undefined
        ? props.onAnswer(props.request.id, decision)
        : props.onAnswer(props.request.id, decision, option));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send the answer");
    } finally {
      setAnswering(false);
    }
  };

  return (
    <div
      role="group"
      aria-label={`Approval ${props.request.code}: ${props.request.title}`}
      class="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 px-4 py-3 shadow-sm"
    >
      <div class="flex items-start gap-2.5">
        <ShieldCheck class="mt-0.5 w-5 h-5 flex-shrink-0 text-amber-600 dark:text-amber-400" />
        <div class="min-w-0 flex-1">
          <p class="text-sm font-medium text-text-primary break-words">
            {props.request.title}
          </p>
          <p class="text-xs text-text-tertiary break-words">
            {props.request.agentName}
            <Show when={props.request.askedBy}>
              {(askedBy) => <> · asked for by {askedBy()}</>}
            </Show>
          </p>
        </div>
      </div>
      <Show when={props.request.details}>
        <pre class="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-white/70 dark:bg-gray-900/40 px-3 py-2 font-mono text-xs text-text-secondary">
          {props.request.details}
        </pre>
      </Show>
      <Show when={props.request.confirmation}>
        {(asked) => (
          <p class="mt-2 text-sm text-text-primary break-words">
            <span class="font-medium">{asked().service} asks:</span>{' '}
            {asked().question || 'Do you want to allow this?'}
          </p>
        )}
      </Show>
      <div class="mt-2.5 flex flex-wrap items-center gap-2">
        <Show
          when={props.request.confirmation}
          fallback={
            <button
              type="button"
              disabled={answering()}
              onClick={() => void answer('yes')}
              class={`${buttonClass} bg-primary hover:bg-primary-hover text-white`}
            >
              Allow once
            </button>
          }
        >
          {(asked) => (
            <For each={asked().options}>
              {(option, index) => (
                <button
                  type="button"
                  disabled={answering()}
                  onClick={() => void answer('yes', option.value)}
                  class={`${buttonClass} text-left break-words min-w-0 ${
                    index() === 0
                      ? 'bg-primary hover:bg-primary-hover text-white'
                      : 'bg-fill hover:bg-fill-strong text-text-primary'
                  }`}
                >
                  {option.label}
                </button>
              )}
            </For>
          )}
        </Show>
        <button
          type="button"
          disabled={answering()}
          onClick={() => void answer('no')}
          class={`${buttonClass} bg-fill hover:bg-fill-strong text-text-primary`}
        >
          Deny
        </button>
        <Show when={props.request.alwaysLabel}>
          {(label) => (
            <button
              type="button"
              disabled={answering()}
              onClick={() => void answer('always')}
              class={`${buttonClass} text-text-secondary hover:bg-fill text-left break-words min-w-0`}
            >
              {label()}
            </button>
          )}
        </Show>
      </div>
      <Show when={error()}>
        <p role="alert" class="mt-2 text-xs text-red-600 dark:text-red-400">
          {error()}
        </p>
      </Show>
    </div>
  );
}
