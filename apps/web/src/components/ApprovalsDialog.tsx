import { For, Show, createSignal } from 'solid-js';
import type { ApprovalsDialogProps } from '@aidyagent/shared-types';
import { resolveApproval } from '../lib/api-tasks';
import { refreshPendingApprovals } from '../lib/workflow-live';
import { answerApproval } from '../lib/approvals-live';
import { ApprovalRequestCard } from './ApprovalRequestCard';
import { Modal } from './ui/Modal';

/** Everything waiting for the person: held calls and workflow steps. */
export function ApprovalsDialog(props: ApprovalsDialogProps) {
  const [resolvingId, setResolvingId] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);

  const resolveStep = async (
    subtaskId: string,
    decision: 'approved' | 'rejected',
  ) => {
    setResolvingId(subtaskId);
    setError(null);
    try {
      const result = await resolveApproval(subtaskId, decision);
      if (!result.ok) throw new Error(result.error.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send the answer");
    } finally {
      refreshPendingApprovals();
      setResolvingId(null);
    }
  };

  return (
    <Modal
      isOpen={props.isOpen}
      onClose={props.onClose}
      title="Waiting for you"
      size="lg"
    >
      <div class="space-y-3">
        <Show when={props.requests.length + props.steps.length === 0}>
          <p class="text-sm text-text-tertiary">
            Nothing is waiting for your approval.
          </p>
        </Show>
        <For each={props.requests}>
          {(request) => (
            <div class="space-y-1">
              <ApprovalRequestCard
                request={request}
                onAnswer={answerApproval}
              />
              <button
                type="button"
                class="px-1 text-xs text-primary hover:underline"
                onClick={() => props.onOpenChat(request.chatSessionId)}
              >
                Open the chat
              </button>
            </div>
          )}
        </For>
        <For each={props.steps}>
          {(step) => (
            <div
              role="group"
              aria-label={`Workflow step: ${step.title}`}
              class="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 px-4 py-3"
            >
              <p class="text-sm font-medium text-text-primary break-words">
                {step.title}
              </p>
              <p class="text-xs text-text-tertiary break-words">
                Workflow: {step.taskTitle}
              </p>
              <div class="mt-2.5 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={resolvingId() === step.subtaskId}
                  onClick={() => void resolveStep(step.subtaskId, 'approved')}
                  class="rounded-lg bg-primary hover:bg-primary-hover px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
                >
                  Approve
                </button>
                <button
                  type="button"
                  disabled={resolvingId() === step.subtaskId}
                  onClick={() => void resolveStep(step.subtaskId, 'rejected')}
                  class="rounded-lg bg-fill hover:bg-fill-strong px-3 py-1.5 text-sm font-medium text-text-primary disabled:opacity-50"
                >
                  Reject
                </button>
              </div>
            </div>
          )}
        </For>
        <Show when={error()}>
          <p role="alert" class="text-xs text-red-600 dark:text-red-400">
            {error()}
          </p>
        </Show>
      </div>
    </Modal>
  );
}
