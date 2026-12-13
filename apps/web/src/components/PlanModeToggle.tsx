import { Show } from 'solid-js';
import { ListChecks } from 'lucide-solid';
import type { PlanModeToggleProps } from '@aidyagent/shared-types';

/**
 * Switches plan mode for the next messages: the agent only reads, then
 * proposes a plan to approve.
 */
export function PlanModeToggle(props: PlanModeToggleProps) {
  const title = () =>
    props.on
      ? 'Plan mode is on: the agent explores and proposes a plan before changing anything'
      : 'Plan mode: have the agent propose a plan before it changes anything';
  return (
    <button
      type="button"
      aria-pressed={props.on}
      aria-label="Plan mode"
      title={title()}
      disabled={props.disabled}
      onClick={() => props.onToggle()}
      class={`flex-shrink-0 flex items-center justify-center gap-1 rounded-full text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
        props.variant === 'icon' ? 'w-8 h-8' : 'h-9 px-2.5'
      } ${
        props.on
          ? 'bg-primary/10 text-primary'
          : 'text-text-muted hover:bg-gray-100 dark:hover:bg-gray-700'
      }`}
    >
      <ListChecks size={16} />
      <Show when={props.variant !== 'icon'}>
        <span>Plan</span>
      </Show>
    </button>
  );
}
