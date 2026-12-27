/** API client for held tool calls (see the server's ApprovalService). */

import type {
  ApprovalDecision,
  WaitingApprovalDto,
} from '@aidyagent/shared-types';
import { API_BASE } from './api';
import { getStoredToken } from './auth-token';

const authHeader = (): Record<string, string> => {
  const token = getStoredToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
};

/** Calls waiting for an answer, oldest first. */
export async function listWaitingApprovals(): Promise<WaitingApprovalDto[]> {
  const response = await fetch(`${API_BASE}/api/approvals/requests`, {
    headers: authHeader(),
  });
  if (!response.ok) {
    throw new Error(`Couldn't load approvals: ${response.statusText}`);
  }
  const body = (await response.json()) as { data?: WaitingApprovalDto[] };
  return body.data ?? [];
}

/** Answers a held call. An approved one runs right away, as it was shown. */
export async function answerWaitingApproval(
  id: string,
  decision: ApprovalDecision,
  option?: string,
): Promise<void> {
  const response = await fetch(
    `${API_BASE}/api/approvals/requests/${encodeURIComponent(id)}/answer`,
    {
      method: 'POST',
      headers: { ...authHeader(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        decision,
        ...(option !== undefined && { option }),
      }),
    },
  );
  if (response.ok) return;
  const body = (await response.json().catch(() => ({}))) as {
    error?: { message?: string };
  };
  throw new Error(
    body.error?.message ?? `Couldn't answer: ${response.statusText}`,
  );
}
