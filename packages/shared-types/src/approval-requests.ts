/**
 * Approval requests answered away from the web card: by the owner on WhatsApp
 * (or another channel), or from the list in the web app. Stored in the
 * database, so a request survives a restart between question and answer.
 */

import type {
  HeldToolCall,
  RunStarter,
  ToolApprovalScope,
} from './tool-approval.js';
import type { OutgoingChannelFile } from './channel-media.js';
import type { McpConfirmation, McpConfirmationOption } from './mcp.js';
import type { PendingApprovalDto } from './tasks.js';

/** How long a held tool call waits for an answer. */
export const APPROVAL_REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
/** Answered requests are deleted after this; they can hold customer data. */
export const APPROVAL_REQUEST_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** Most held calls one conversation can have waiting. */
export const APPROVAL_REQUESTS_PER_CHAT_MAX = 5;
/** Three digits, so a "no 2, please" in a chat isn't taken for an answer. */
export const APPROVAL_FIRST_CODE = 101;

/** WebSocket event: a request was added, answered or expired. */
export const APPROVALS_UPDATED_EVENT = 'approvals.updated';

export const APPROVAL_REQUEST_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'expired',
  /** Answered somewhere else, or the question couldn't be delivered. */
  'cancelled',
] as const;
export type ApprovalRequestStatus = (typeof APPROVAL_REQUEST_STATUSES)[number];

export const APPROVAL_DECISIONS = ['yes', 'no', 'always'] as const;
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

/** A tool call waiting for approval, with what the person is shown. */
export type HeldToolRequest = {
  kind: 'tool';
  sessionId: string;
  agentId: string;
  call: HeldToolCall;
  scope: ToolApprovalScope;
  startedBy: RunStarter;
  /** What the call does, in the server's own words. */
  title: string;
  /** The arguments, one per line, quoted. */
  details: string;
  /** Who caused it, when it wasn't the owner. */
  askedBy?: string;
  /** The rule "always" would add; absent when it isn't offered. */
  allowRule?: string;
  /** The file the call would send, which the owner gets to see first. */
  file?: OutgoingChannelFile;
  /** Set when the service asks, not Aidy: its question and the answers. */
  confirmation?: McpConfirmation;
};

/** A workflow's approval step, which can be answered with the same words. */
export type HeldWorkflowStep = {
  kind: 'workflow_step';
  taskId: string;
  taskTitle: string;
  subtaskId: string;
  title: string;
};

export type ApprovalRequestPayload = HeldToolRequest | HeldWorkflowStep;

export type ApprovalRequest = {
  id: string;
  /** The number the owner answers with ("yes 101"). Never reused. */
  code: number;
  status: ApprovalRequestStatus;
  payload: ApprovalRequestPayload;
  createdAt: string;
  /** Null = waits until answered. */
  expiresAt: string | null;
  /** When the owner got the question; null while it waits for quiet hours. */
  askedAt: string | null;
  /** The reason given with the answer. */
  note: string | null;
};

export type NewApprovalRequest = {
  payload: ApprovalRequestPayload;
  expiresAt: Date | null;
};

export type ApprovalAnswerInput = {
  /** Where the answer came from, e.g. `owner:whatsapp` or `web`. */
  answeredBy: string;
  note?: string;
  /** Which of the service's answers was picked, by its `value`. */
  option?: string;
};

/** An answer as it is stored. */
export type RecordedApprovalAnswer = Pick<
  ApprovalAnswerInput,
  'answeredBy' | 'note'
> & {
  /** Replaces the request's payload, when the answer is part of the call. */
  payload?: ApprovalRequestPayload;
};

/** A service's question, as the web app shows it. */
export type WaitingConfirmationDto = {
  /** E.g. "Gmail". */
  service: string;
  question: string;
  options: McpConfirmationOption[];
};

/** A held tool call, as the web app lists it. */
export type WaitingApprovalDto = {
  id: string;
  code: number;
  title: string;
  details: string;
  agentId: string;
  agentName: string;
  askedBy?: string;
  /** The chat this belongs to: the one that started the work. */
  chatSessionId: string;
  /** What "Always allow" would cover, if it is offered. */
  alwaysLabel?: string;
  /** Set when the service asks: its answers replace Aidy's. */
  confirmation?: WaitingConfirmationDto;
  /** Set when the person is asked to do a step in this browser. */
  browserId?: string;
  createdAt: string;
  expiresAt: string | null;
};

/** Props of the web card that shows a held call. */
export type ApprovalRequestCardProps = {
  request: WaitingApprovalDto;
  /**
   * Rejects with the reason when the answer didn't go through. `option` is one
   * of the service's answers, if it asked.
   */
  onAnswer: (
    id: string,
    decision: ApprovalDecision,
    option?: string,
  ) => Promise<void>;
};

export type ChatApprovalsProps = {
  /** The open chat; only its requests are shown. */
  sessionId: string | undefined;
};

export type ApprovalsDialogProps = {
  isOpen: boolean;
  requests: WaitingApprovalDto[];
  /** Workflow steps waiting for a decision. */
  steps: PendingApprovalDto[];
  onOpenChat: (sessionId: string) => void;
  onClose: () => void;
};

/** What asking the owner led to. */
export type HoldResult =
  | {
      ok: true;
      code: number;
      /** The question, for a chat where it is the reply. */
      question: string;
    }
  | { ok: false; reason: 'too_many' | 'unreachable' };

/** The result a held call gives the model instead of its own. */
export type HeldCallAnswer = {
  ok: true;
  content: string;
  /** Ends the run with this as the reply: the question for the owner. */
  endRunWith?: string;
};

/** What came of answering a request. */
export type ApprovalAnswerResult =
  | { ok: true; request: ApprovalRequest }
  | {
      ok: false;
      code: 'not_waiting' | 'always_unavailable' | 'failed';
      error: string;
    };

/** A message that arrived on a channel, before anything else handles it. */
export type IncomingChannelMessage = {
  channelId: string;
  /** Every id the sender is known by (phone number, WhatsApp LID…). */
  senderIds: string[];
  /** The chat it was sent in. */
  target: string;
  /** A one-to-one chat, not a group or a server channel. */
  direct: boolean;
  text: string;
};

/** An answer the owner typed in a chat. */
export type ParsedApprovalAnswer = {
  decision: ApprovalDecision;
  code?: number;
  /** "101 2" picks the second of the service's answers. */
  choice?: number;
  /** What followed "no 101". */
  reason?: string;
};
