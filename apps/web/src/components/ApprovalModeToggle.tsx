import { Show } from 'solid-js';
import { Zap } from 'lucide-solid';
import type { ApprovalModeToggleProps } from '@aidyagent/shared-types';

/**
 * Switches this chat between manual (risky tools ask first) and auto (they
 * run without asking).
 */
export function ApprovalModeToggle(props: ApprovalModeToggleProps) {
  const title = () =>
    props.on
      ? 'Auto mode is on: shell commands, deletes, pushes, browser and connector actions run without asking in this chat'
      : 'Manual mode: the agent asks before running shell commands, deletes, pushes, browser and connector actions. Click for auto mode in this chat';
  return (
    <button
      type="button"
      aria-pressed={props.on}
      aria-label="Auto mode"
      title={title()}
      disabled={props.disabled}
      onClick={() => props.onToggle()}
      class={`flex-shrink-0 flex items-center justify-center gap-1 rounded-full text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
        props.variant === 'icon' ? 'w-8 h-8' : 'h-9 px-2.5'
      } ${
        props.on
          ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
          : 'text-text-muted hover:bg-gray-100 dark:hover:bg-gray-700'
      }`}
    >
      <Zap size={16} />
      <Show when={props.variant !== 'icon'}>
        <span>Auto</span>
      </Show>
    </button>
  );
}
