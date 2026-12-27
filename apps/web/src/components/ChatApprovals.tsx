import { For, Show, createMemo } from 'solid-js';
import type { ChatApprovalsProps } from '@aidyagent/shared-types';
import { answerApproval, useWaitingApprovals } from '../lib/approvals-live';
import { ApprovalRequestCard } from './ApprovalRequestCard';

/** The calls of this chat that wait for an answer, above the message box. */
export function ChatApprovals(props: ChatApprovalsProps) {
  const waiting = useWaitingApprovals();
  const here = createMemo(() =>
    waiting().filter((r) => r.chatSessionId === props.sessionId),
  );
  return (
    <Show when={here().length > 0}>
      <div class="mx-4 my-2 max-h-[45vh] space-y-2 overflow-y-auto">
        <For each={here()}>
          {(request) => (
            <ApprovalRequestCard request={request} onAnswer={answerApproval} />
          )}
        </For>
      </div>
    </Show>
  );
}
