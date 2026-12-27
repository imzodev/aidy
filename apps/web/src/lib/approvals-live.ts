/**
 * Tool calls waiting for the person's answer, as one app-wide list: the cards
 * in a chat and the "Approvals" row in the sidebar show the same one.
 */

import { createSignal, onMount, type Accessor } from 'solid-js';
import {
  APPROVALS_UPDATED_EVENT,
  type ApprovalDecision,
  type WaitingApprovalDto,
} from '@aidyagent/shared-types';
import { answerWaitingApproval, listWaitingApprovals } from './api-approvals';
import { onServerEvent } from './live-events';

const [waiting, setWaiting] = createSignal<WaitingApprovalDto[]>([]);
let refreshTimer: number | undefined;

/** Refetch the waiting calls (debounced across all callers). */
export function refreshWaitingApprovals(): void {
  window.clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => {
    void listWaitingApprovals()
      .then(setWaiting)
      .catch(() => {
        // Keep the last known list; the next event or reconnect retries.
      });
  }, 100);
}

/** Answers a call and updates every place that lists it. */
export async function answerApproval(
  id: string,
  decision: ApprovalDecision,
  option?: string,
): Promise<void> {
  try {
    await answerWaitingApproval(id, decision, option);
  } finally {
    // Also after an error: it may have been answered on WhatsApp.
    refreshWaitingApprovals();
  }
}

/** Tool calls waiting for an answer, kept fresh while mounted. */
export function useWaitingApprovals(): Accessor<WaitingApprovalDto[]> {
  onMount(refreshWaitingApprovals);
  onServerEvent(APPROVALS_UPDATED_EVENT, refreshWaitingApprovals);
  return waiting;
}
