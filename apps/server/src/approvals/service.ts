import { stat } from 'node:fs/promises';
import type {
  ApprovalRequestsStore,
  SessionChannelsStore,
} from '@aidyagent/db';
import {
  APPROVAL_REQUEST_KEEP_MS,
  APPROVAL_REQUEST_TTL_MS,
  APPROVAL_REQUESTS_PER_CHAT_MAX,
  allowRuleListFor,
  browserIdFor,
  isBrowserHandover,
  type ApprovalAnswerInput,
  type ApprovalAnswerResult,
  type ApprovalDecision,
  type ApprovalRequest,
  type ApprovalRequestPayload,
  type HeldToolRequest,
  type HeldWorkflowStep,
  type HoldResult,
  type IncomingChannelMessage,
  type ParsedApprovalAnswer,
  type ToolAuditInput,
  type WaitingApprovalDto,
} from '@aidyagent/shared-types';
import type { AgentRegistry } from '../agents/registry.js';
import type {
  AssistantService,
  NotifyOwnerResult,
} from '../assistant/service.js';
import type { createLogger } from '../lib/logger.js';
import { approvedCallId } from '../sessions/approved-call.js';
import {
  startServerRun,
  type ServerRunDeps,
  type ServerRunResult,
} from '../sessions/server-run.js';
import type { SessionMessageService } from '../sessions/service.js';
import type { TaskService } from '../tasks/service.js';
import { stableArgsKey } from '../tools/approval-policy.js';
import { connectorName } from '../tools/connector-policy.js';
import { redactToolArgs } from '../tools/audit-redact.js';
import { parseApprovalAnswer, withoutAnswerHints } from './answer.js';
import {
  alwaysCovers,
  buildAnswerPrompt,
  buildFileChangedPrompt,
  buildReportPrompt,
  buildStepQuestion,
  buildToolQuestion,
  describeRequest,
  plainYes,
} from './message.js';

export type ApprovalServiceDeps = {
  store: ApprovalRequestsStore;
  sessions: Pick<
    SessionMessageService,
    | 'submitMessageStreaming'
    | 'waitUntilIdle'
    | 'openBrowserWindow'
    | 'getSession'
    | 'listMessages'
  >;
  sessionChannels: Pick<SessionChannelsStore, 'find'>;
  assistant: Pick<
    AssistantService,
    | 'ownerReachable'
    | 'inQuietHours'
    | 'notifyOwner'
    | 'sendToConversation'
    | 'isOwnerSender'
    | 'mayBeOwnerChat'
  >;
  agents: Pick<AgentRegistry, 'getAgent' | 'addToolAllowRule'>;
  runEvents?: ServerRunDeps['runEvents'];
  getTaskService: () =>
    | Pick<TaskService, 'resolveApproval' | 'listPendingApprovals'>
    | undefined;
  recordToolAudit?: (entry: ToolAuditInput) => void;
  /** Called when the list of waiting requests changes. */
  onChange?: () => void;
  /** Called when the owner won't do what a chat asked for in the browser. */
  onHandoverRefused?: (chatId: string) => void;
  logger: ReturnType<typeof createLogger>;
};

const SWEEP_INTERVAL_MS = 60_000;
/** Time for channels and connectors to reconnect after a restart. */
const CATCH_UP_DELAY_MS = 15_000;

const FILE_CHANGED = 'the file was changed after you were asked';

/** The owner approved the file they saw, not what is in its place now. */
async function fileChanged(
  request: ApprovalRequest,
  payload: HeldToolRequest,
): Promise<boolean> {
  if (!payload.file) return false;
  const stats = await stat(payload.file.path).catch(() => undefined);
  // A file that is gone makes the call itself fail, which says so.
  return stats !== undefined && stats.mtimeMs > Date.parse(request.createdAt);
}

/**
 * Whether the owner is asked by a message of its own. Otherwise they are in
 * the chat that asked: the question is the reply there, or shows in the web
 * app.
 */
const asksByMessage = (payload: ApprovalRequestPayload): boolean =>
  payload.kind === 'workflow_step' ||
  payload.startedBy.driver === 'customer_chat' ||
  payload.startedBy.driver === 'automation';

/**
 * Asks the owner about calls that nobody can approve on a card: those of a
 * customer's chat, of the owner's own WhatsApp chat, of an agent working for
 * another one, and of automations set to ask. Then runs the call exactly as
 * asked, or tells the agent it was refused.
 *
 * Only the owner's own message or the web app can answer. No tool can, so a
 * model can't approve its own call.
 */
export class ApprovalService {
  /** Question text → request, to notice when a question was the last message. */
  private readonly questions = new Map<string, string>();
  /** Other messages this service wrote, until they are sent. */
  private readonly ownReplies = new Set<string>();
  /** WhatsApp chats without a phone number that are known not to be the owner's. */
  private readonly otherChats = new Set<string>();
  /** The request asked about in the last message sent to the owner's chat. */
  private lastAsked: string | undefined;
  private holding: Promise<unknown> = Promise.resolve();
  private sweepTimer: ReturnType<typeof setInterval> | undefined;
  private catchUpTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly deps: ApprovalServiceDeps) {}

  /** Closes old requests and catches up on what a restart interrupted. */
  start(catchUpDelayMs: number = CATCH_UP_DELAY_MS): void {
    this.sweepTimer ??= setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    this.sweepTimer.unref();
    this.catchUpTimer ??= setTimeout(() => void this.catchUp(), catchUpDelayMs);
    this.catchUpTimer.unref();
  }

  stop(): void {
    clearInterval(this.sweepTimer);
    clearTimeout(this.catchUpTimer);
    this.sweepTimer = undefined;
    this.catchUpTimer = undefined;
  }

  /** Acts on answers given just before the server stopped. */
  private async catchUp(): Promise<void> {
    try {
      for (const request of await this.deps.store.listAnsweredNotStarted()) {
        this.act(request);
      }
    } catch (err) {
      this.deps.logger.error('Could not catch up on approval answers', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    await this.sweep();
  }

  // ── Asking ─────────────────────────────────────────────────────────────────

  /** Stores a risky call and asks the owner about it. */
  hold(request: Omit<HeldToolRequest, 'askedBy'>): Promise<HoldResult> {
    // One at a time: agents working side by side share a chat's limit.
    const held = this.holding.then(() => this.holdNow(request));
    this.holding = held.catch(() => undefined);
    return held;
  }

  private async holdNow(
    input: Omit<HeldToolRequest, 'askedBy'>,
  ): Promise<HoldResult> {
    const { store, assistant } = this.deps;
    const chatId = input.startedBy.sessionId;
    const inThisChat = (await store.listPending()).filter(
      (r) =>
        r.payload.kind === 'tool' && r.payload.startedBy.sessionId === chatId,
    );
    const same = inThisChat.find((r) => isSameCall(r, input));
    if (same) {
      return { ok: true, code: same.code, question: this.questionFor(same) };
    }
    if (inThisChat.length >= APPROVAL_REQUESTS_PER_CHAT_MAX) {
      return { ok: false, reason: 'too_many' };
    }
    if (asksByMessage(input) && !assistant.ownerReachable()) {
      return { ok: false, reason: 'unreachable' };
    }

    const askedBy = await this.describeAsker(input);
    const request = await store.create({
      payload: { ...input, ...(askedBy !== undefined && { askedBy }) },
      expiresAt: new Date(Date.now() + APPROVAL_REQUEST_TTL_MS),
    });
    const question = this.questionFor(request);
    if (!(await this.deliverQuestion(request, question))) {
      await store.cancel(request.id);
      this.forget(request.id);
      return { ok: false, reason: 'unreachable' };
    }
    this.deps.onChange?.();
    return { ok: true, code: request.code, question };
  }

  /** False when the owner can't be asked. */
  private async deliverQuestion(
    request: ApprovalRequest,
    question: string,
  ): Promise<boolean> {
    const { assistant, store } = this.deps;
    const { payload } = request;
    if (asksByMessage(payload)) {
      // Sent by the sweep once they end, so a restart doesn't lose it.
      if (assistant.inQuietHours()) return true;
      const sent = await this.sendQuestion(payload, question);
      if (sent.ok) await store.markAsked(request.id);
      return sent.ok;
    }
    if (payload.kind !== 'tool') return false;
    const { driver, sessionId } = payload.startedBy;
    // A helper of the agent in the owner's chat: its own chat isn't theirs.
    if (driver === 'owner_chat' && sessionId !== payload.sessionId) {
      return assistant.sendToConversation(sessionId, {
        text: question,
        files: [],
      });
    }
    // In the owner's chat the run replies with the question; in the web app
    // the request shows above the message box.
    return true;
  }

  /** With the file the call would send, so the owner sees what they approve. */
  private sendQuestion(
    payload: ApprovalRequestPayload,
    question: string,
  ): Promise<NotifyOwnerResult> {
    const file = payload.kind === 'tool' ? payload.file : undefined;
    return this.deps.assistant.notifyOwner(question, {
      urgent: true,
      ...(file && { file }),
    });
  }

  private async describeAsker(
    input: Omit<HeldToolRequest, 'askedBy'>,
  ): Promise<string | undefined> {
    const { driver, sessionId } = input.startedBy;
    if (driver === 'automation') return 'a background run';
    if (driver !== 'customer_chat') return undefined;
    const route = await this.deps.sessionChannels.find(sessionId);
    if (!route) return 'someone on a channel';
    if (route.channelType !== 'whatsapp') {
      return `${route.channelType} user ${route.senderId}`;
    }
    // WhatsApp sometimes gives only its own id, which isn't a phone number.
    return route.target === `${route.senderId}@lid`
      ? `a customer (WhatsApp id ${route.senderId})`
      : `customer +${route.senderId}`;
  }

  /** Asks the owner about a workflow's approval step. */
  async askAboutStep(step: Omit<HeldWorkflowStep, 'kind'>): Promise<void> {
    const request = await this.deps.store.create({
      payload: { kind: 'workflow_step', ...step },
      expiresAt: null,
    });
    // It stays in the web app either way, so a failure is only logged.
    if (!(await this.deliverQuestion(request, this.questionFor(request)))) {
      this.deps.logger.warn('Could not ask the owner about a workflow step', {
        taskId: step.taskId,
      });
    }
  }

  /** Sends the questions held back during quiet hours. */
  private async askHeldBack(): Promise<void> {
    const { assistant, store } = this.deps;
    if (assistant.inQuietHours() || !assistant.ownerReachable()) return;
    const pending = await this.listWaiting();
    for (const request of pending) {
      if (request.askedAt !== null || !asksByMessage(request.payload)) continue;
      const question = this.questionFor(request);
      const sent = await this.sendQuestion(request.payload, question);
      // Most likely the channel is reconnecting; the next sweep tries again.
      if (!sent.ok) return;
      await store.markAsked(request.id);
    }
  }

  private questionFor(request: ApprovalRequest): string {
    const { payload, code } = request;
    const question =
      payload.kind === 'tool'
        ? buildToolQuestion(code, payload, this.agentName(payload.agentId))
        : buildStepQuestion(code, payload);
    this.questions.set(question, request.id);
    return question;
  }

  private agentName(agentId: string): string {
    return this.deps.agents.getAgent(agentId)?.name ?? agentId;
  }

  // ── Answers from a chat ────────────────────────────────────────────────────

  /** Keeps text an agent wrote from passing for one of these questions. */
  async checkOutgoing(
    channelId: string,
    target: string,
    text: string,
  ): Promise<string> {
    const own = text.trim();
    if (this.ownReplies.delete(own) || this.questions.has(own)) return text;
    if (!this.mayBeOwnerChat(channelId, target)) return text;
    try {
      const pending = await this.deps.store.listPending();
      return withoutAnswerHints(text, new Set(pending.map((r) => r.code)));
    } catch (err) {
      this.deps.logger.warn('Could not check a message to the owner', { err });
      return text;
    }
  }

  /**
   * Notes every message Aidy sends on a channel. A plain "yes" only counts
   * when the question was the last thing the owner got.
   */
  noteSent(channelId: string, target: string, text: string): void {
    if (!this.mayBeOwnerChat(channelId, target)) return;
    this.lastAsked = this.questions.get(text.trim());
  }

  private mayBeOwnerChat(channelId: string, target: string): boolean {
    return (
      !this.otherChats.has(target) &&
      this.deps.assistant.mayBeOwnerChat(channelId, target)
    );
  }

  /**
   * Remembers whose chat a WhatsApp id (`…@lid`) is, which only a message from
   * it can tell. Without a phone number it stays a possible owner's chat.
   */
  private noteWhoseChat(message: IncomingChannelMessage): void {
    const { target, senderIds, direct } = message;
    if (!direct || !target.endsWith('@lid')) return;
    if (this.deps.assistant.isOwnerSender(message)) {
      this.otherChats.delete(target);
    } else if (senderIds.some((id) => `${id}@lid` !== target)) {
      this.otherChats.add(target);
    }
  }

  /**
   * Handles the owner's answer to a request. Returns what to reply ('' for
   * nothing), or null when the message is ordinary chat.
   */
  async handleChannelMessage(
    message: IncomingChannelMessage,
  ): Promise<string | null> {
    this.noteWhoseChat(message);
    const reply = await this.replyToAnswer(message);
    if (reply) this.ownReplies.add(reply.trim());
    return reply;
  }

  private async replyToAnswer(
    message: IncomingChannelMessage,
  ): Promise<string | null> {
    if (!this.deps.assistant.isOwnerSender(message)) return null;
    const answer = parseApprovalAnswer(message.text);
    if (!answer) return null;
    const waiting = await this.listWaiting();
    const found = await this.findAnswered(answer, waiting);
    if (found === null || typeof found === 'string') return found;

    const option = pickedOption(found, answer.choice);
    const result = await this.answer(found, answer.decision, {
      answeredBy: `owner:${message.channelId}`,
      ...(answer.reason !== undefined && { note: answer.reason }),
      ...(option !== undefined && { option }),
    });
    if (!result.ok) return result.error;
    const { request } = result;
    // The agent replies here itself.
    if (
      request.payload.kind === 'tool' &&
      request.payload.startedBy.driver === 'owner_chat'
    ) {
      return '';
    }
    const label = `${request.code} (${describeRequest(request)})`;
    if (request.status === 'rejected') return `👍 Refused ${label}.`;
    return request.payload.kind === 'tool'
      ? `👍 Approved ${label}. Running it now; I'll write again only if it fails.`
      : `👍 Approved ${label}.`;
  }

  /** The request an answer is about, a reply to send instead, or null. */
  private async findAnswered(
    answer: ParsedApprovalAnswer,
    waiting: ApprovalRequest[],
  ): Promise<ApprovalRequest | string | null> {
    const list = () =>
      waiting.map((r) => `${r.code}: ${describeRequest(r)}`).join('\n');
    if (answer.code !== undefined) {
      const request = waiting.find((r) => r.code === answer.code);
      if (answer.choice !== undefined) {
        // Two numbers are only an answer to a question that lists some.
        if (!request || !hasConfirmation(request)) return null;
        return pickedOption(request, answer.choice) === undefined
          ? `${request.code} has no answer ${answer.choice}. ${this.questionFor(request)}`
          : request;
      }
      if (request) return request;
      const closed = await this.deps.store.findByCode(answer.code);
      if (closed) {
        return `Request ${closed.code} (${describeRequest(closed)}) is no longer waiting: ${CLOSED_AS[closed.status]}.`;
      }
      return waiting.length > 0 && answer.decision !== 'no'
        ? `There is no request ${answer.code}. Waiting:\n${list()}`
        : null;
    }
    const asked = waiting.find((r) => r.id === this.lastAsked);
    if (!asked) return null;
    return waiting.length === 1
      ? asked
      : `${waiting.length} requests are waiting, so add the number, like "${answer.decision} ${asked.code}":\n${list()}`;
  }

  // ── Answering ──────────────────────────────────────────────────────────────

  /**
   * Records an answer and acts on it. The first answer wins, wherever it
   * comes from.
   */
  async answer(
    request: ApprovalRequest,
    decision: ApprovalDecision,
    by: ApprovalAnswerInput,
  ): Promise<ApprovalAnswerResult> {
    const { payload } = request;
    if (decision === 'always' && !isToolWithRule(payload)) {
      return {
        ok: false,
        code: 'always_unavailable',
        error: `"Always" isn't available for ${request.code} (${describeRequest(request)}). Reply "yes ${request.code}" to allow it once.`,
      };
    }
    const confirmed =
      decision === 'no' ? undefined : confirmedPayload(payload, by.option);
    if (confirmed === null) {
      return {
        ok: false,
        code: 'failed',
        error: `That isn't one of the answers to request ${request.code}.`,
      };
    }
    const answered = await this.deps.store.answer(
      request.id,
      decision === 'no' ? 'rejected' : 'approved',
      {
        answeredBy: by.answeredBy,
        ...(by.note !== undefined && { note: by.note }),
        ...(confirmed && { payload: confirmed }),
      },
    );
    if (!answered) {
      return {
        ok: false,
        code: 'not_waiting',
        error: `Request ${request.code} was already answered.`,
      };
    }
    this.forget(answered.id);
    this.deps.onChange?.();
    if (payload.kind === 'workflow_step') {
      return this.answerStep(answered, payload, by);
    }
    this.audit(
      payload,
      decision === 'no' ? 'approval_denied' : 'approval_granted',
    );
    if (decision === 'always') this.addRule(payload);
    this.act(answered);
    return { ok: true, request: answered };
  }

  private async answerStep(
    request: ApprovalRequest,
    step: HeldWorkflowStep,
    by: ApprovalAnswerInput,
  ): Promise<ApprovalAnswerResult> {
    const result = await this.deps
      .getTaskService()
      ?.resolveApproval(
        step.subtaskId,
        request.status === 'approved' ? 'approved' : 'rejected',
        by.note,
        by.answeredBy,
      );
    if (result?.ok) return { ok: true, request };
    return {
      ok: false,
      code: 'failed',
      error: `Couldn't answer ${request.code}: ${result?.error.message ?? 'workflows are not available'}`,
    };
  }

  private addRule(payload: HeldToolRequest): void {
    if (!payload.allowRule) return;
    const added = this.deps.agents.addToolAllowRule(
      payload.agentId,
      payload.allowRule,
      allowRuleListFor(payload.startedBy.driver),
    );
    if (added) {
      this.audit(payload, 'allow_rule_added', { rule: payload.allowRule });
    } else {
      this.deps.logger.warn('Could not save the always-allow rule', {
        agentId: payload.agentId,
        toolName: payload.call.name,
      });
    }
  }

  private audit(
    payload: HeldToolRequest,
    event: ToolAuditInput['event'],
    args: Record<string, unknown> = payload.call.arguments,
  ): void {
    this.deps.recordToolAudit?.({
      sessionId: payload.sessionId,
      agentId: payload.agentId,
      toolName: payload.call.name,
      event,
      args: redactToolArgs(payload.call.name, args),
    });
  }

  // ── Acting on an answer ────────────────────────────────────────────────────

  /** In the background: the person who answered shouldn't wait for the run. */
  private act(request: ApprovalRequest): void {
    const { payload } = request;
    if (payload.kind !== 'tool') return;
    void this.runAnswer(request, payload).catch((err: unknown) => {
      this.deps.logger.error('Could not act on an approval answer', {
        code: request.code,
        error: err instanceof Error ? err.message : String(err),
      });
      return this.reportFailure(
        request,
        payload,
        'something went wrong in Aidy',
      );
    });
  }

  private async runAnswer(
    request: ApprovalRequest,
    payload: HeldToolRequest,
  ): Promise<void> {
    const { sessions, store } = this.deps;
    const { sessionId, agentId, startedBy } = payload;
    await sessions.waitUntilIdle(sessionId);
    const changed =
      request.status === 'approved' && (await fileChanged(request, payload));
    const approved = request.status === 'approved' && !changed;
    // Marked before it runs, so a restart from here on can't run it twice.
    if (!(await store.start(request.id))) return;
    if (!approved && isBrowserHandover(payload.call.name)) {
      this.deps.onHandoverRefused?.(sessionId);
    }
    if (!(await sessions.getSession(sessionId))) {
      if (approved) {
        await this.reportFailure(request, payload, 'its chat no longer exists');
      }
      return;
    }
    if (changed) await this.reportFailure(request, payload, FILE_CHANGED);

    if (approved && payload.scope === 'browser') {
      sessions.openBrowserWindow(sessionId, startedBy);
    }
    const inOwnChat = startedBy.sessionId === sessionId;
    const result = await startServerRun(this.runDeps(), {
      sessionId,
      agentId,
      origin: 'approval',
      content: changed
        ? buildFileChangedPrompt(request, payload)
        : buildAnswerPrompt(request, payload),
      startedBy,
      ...(approved &&
        payload.scope !== 'browser' && { approvedCall: payload.call }),
      // Aidy's own questions to somebody in the web chat are cards there, so
      // this is a service's question.
      ...(inOwnChat &&
        startedBy.driver === 'web' && {
          attended: true,
          ...(startedBy.approvalMode !== undefined && {
            approvalMode: startedBy.approvalMode,
          }),
        }),
      ...(inOwnChat &&
        startedBy.driver !== 'automation' && {
          resumable:
            startedBy.driver === 'web'
              ? ('chat' as const)
              : ('channel' as const),
        }),
    });
    const failure = approved
      ? await this.whyItFailed(sessionId, result)
      : undefined;
    if (failure !== undefined) {
      await this.reportFailure(request, payload, failure);
    }
    if (inOwnChat) {
      await this.replyInChat(startedBy, result);
      return;
    }
    if (startedBy.driver !== 'automation') {
      await this.reportToChat(request, payload, result);
    }
  }

  /** Tells the agent that gave out the work how it went. */
  private async reportToChat(
    request: ApprovalRequest,
    payload: HeldToolRequest,
    result: ServerRunResult,
  ): Promise<void> {
    const { startedBy } = payload;
    const report = result.ok
      ? result.text || 'It has nothing to add.'
      : `It stopped with an error: ${result.error.message}`;
    await this.deps.sessions.waitUntilIdle(startedBy.sessionId);
    if (!(await this.deps.sessions.getSession(startedBy.sessionId))) return;
    const inWeb = startedBy.driver === 'web';
    const reply = await startServerRun(this.runDeps(), {
      sessionId: startedBy.sessionId,
      agentId: startedBy.agentId,
      origin: 'approval',
      content: buildReportPrompt(
        request,
        payload,
        this.agentName(payload.agentId),
        report,
      ),
      startedBy,
      attended: inWeb,
      ...(startedBy.approvalMode !== undefined && {
        approvalMode: startedBy.approvalMode,
      }),
      resumable: inWeb ? 'chat' : 'channel',
    });
    await this.replyInChat(startedBy, reply);
  }

  private async replyInChat(
    startedBy: HeldToolRequest['startedBy'],
    result: ServerRunResult,
  ): Promise<void> {
    const { driver, sessionId } = startedBy;
    if (driver !== 'owner_chat' && driver !== 'customer_chat') return;
    if (!result.ok || (!result.text && result.files.length === 0)) return;
    if (!(await this.deps.assistant.sendToConversation(sessionId, result))) {
      this.deps.logger.warn('Could not send the reply after an approval', {
        sessionId,
      });
    }
  }

  /** Why an approved call didn't work, or undefined if it did. */
  private async whyItFailed(
    sessionId: string,
    result: ServerRunResult,
  ): Promise<string | undefined> {
    if (!result.ok) return result.error.message;
    const callId = approvedCallId(result.runId);
    const messages = await this.deps.sessions.listMessages(sessionId);
    const answer = messages.find((m) => m.toolCallId === callId);
    return answer?.metadata?.['isError'] === true
      ? answer.content.replace(/^Error:\s*/, '')
      : undefined;
  }

  private async reportFailure(
    request: ApprovalRequest,
    payload: HeldToolRequest,
    why: string,
  ): Promise<void> {
    // In their own chats the agent's reply says it.
    if (!asksByMessage(payload)) return;
    const text = `⚠️ ${request.code} (${describeRequest(request)}) didn't work: ${why.slice(0, 500)}`;
    const sent = await this.deps.assistant.notifyOwner(text);
    if (!sent.ok) {
      this.deps.logger.warn(
        'Could not tell the owner an approved call failed',
        {
          code: request.code,
          error: sent.error,
        },
      );
    }
  }

  private runDeps(): ServerRunDeps {
    return {
      sessionService: this.deps.sessions,
      runEvents: this.deps.runEvents,
    };
  }

  // ── What is waiting ────────────────────────────────────────────────────────

  /**
   * Requests that can still be answered. Closes the ones of workflow steps
   * answered in the web app.
   */
  private async listWaiting(): Promise<ApprovalRequest[]> {
    const pending = await this.deps.store.listPending();
    if (!pending.some((r) => r.payload.kind === 'workflow_step')) {
      return pending;
    }
    const steps = await this.deps.getTaskService()?.listPendingApprovals();
    if (!steps) return pending;
    const waitingSteps = new Set(steps.map((s) => s.id));
    const waiting: ApprovalRequest[] = [];
    for (const request of pending) {
      const { payload } = request;
      if (
        payload.kind === 'workflow_step' &&
        !waitingSteps.has(payload.subtaskId)
      ) {
        await this.deps.store.cancel(request.id);
        this.forget(request.id);
      } else {
        waiting.push(request);
      }
    }
    return waiting;
  }

  /** Held tool calls, for the web app. It lists workflow steps itself. */
  async listForWeb(): Promise<WaitingApprovalDto[]> {
    const pending = await this.deps.store.listPending();
    return pending.flatMap((request) => {
      const { payload } = request;
      if (payload.kind !== 'tool') return [];
      const always = alwaysCovers(payload);
      return [
        {
          id: request.id,
          code: request.code,
          title: payload.title,
          details: payload.details,
          agentId: payload.agentId,
          agentName: this.agentName(payload.agentId),
          ...(payload.askedBy !== undefined && { askedBy: payload.askedBy }),
          chatSessionId: payload.startedBy.sessionId,
          ...(always !== undefined && {
            alwaysLabel: `Always allow ${always}`,
          }),
          ...(payload.confirmation && {
            confirmation: {
              service: connectorName(payload.call.name),
              question: payload.confirmation.question,
              options: payload.confirmation.options,
            },
          }),
          ...(isBrowserHandover(payload.call.name) && {
            browserId: browserIdFor({
              agentId: payload.agentId,
              sessionId: payload.sessionId,
              guest: payload.startedBy.driver === 'customer_chat',
              // Those can't ask: nothing of them may be stored.
              privateChat: false,
            }),
          }),
          createdAt: request.createdAt,
          expiresAt: request.expiresAt,
        },
      ];
    });
  }

  async find(id: string): Promise<ApprovalRequest | null> {
    return this.deps.store.find(id);
  }

  private forget(requestId: string): void {
    for (const [question, id] of this.questions) {
      if (id === requestId) this.questions.delete(question);
    }
    if (this.lastAsked === requestId) this.lastAsked = undefined;
  }

  private async sweep(): Promise<void> {
    try {
      const expired = await this.deps.store.expire();
      for (const request of expired) {
        this.forget(request.id);
        const { payload } = request;
        if (payload.kind !== 'tool') continue;
        this.audit(payload, 'approval_expired');
        if (asksByMessage(payload)) {
          await this.deps.assistant.notifyOwner(
            `⌛ ${request.code} (${describeRequest(request)}) wasn't answered within a day, so it won't run.`,
          );
        }
      }
      if (expired.length > 0) this.deps.onChange?.();
      await this.askHeldBack();
      await this.deps.store.prune(
        new Date(Date.now() - APPROVAL_REQUEST_KEEP_MS),
      );
    } catch (err) {
      this.deps.logger.warn('Could not close old approval requests', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

const CLOSED_AS: Record<ApprovalRequest['status'], string> = {
  // Its time is up but the sweep hasn't run yet.
  pending: 'it expired',
  approved: 'it was approved',
  rejected: 'it was refused',
  expired: 'it expired',
  cancelled: 'it was answered in Aidy or withdrawn',
};

const isToolWithRule = (
  payload: ApprovalRequestPayload,
): payload is HeldToolRequest =>
  payload.kind === 'tool' && payload.allowRule !== undefined;

const hasConfirmation = (request: ApprovalRequest): boolean =>
  request.payload.kind === 'tool' && request.payload.confirmation !== undefined;

/** The answer picked by its number in the question. */
const pickedOption = (
  request: ApprovalRequest,
  choice: number | undefined,
): string | undefined =>
  choice !== undefined && request.payload.kind === 'tool'
    ? request.payload.confirmation?.options[choice - 1]?.value
    : undefined;

/**
 * The request with the person's answer to the service added to its call.
 * Undefined if the service didn't ask, null if it didn't offer that answer.
 */
function confirmedPayload(
  payload: ApprovalRequestPayload,
  picked: string | undefined,
): HeldToolRequest | undefined | null {
  if (payload.kind !== 'tool' || !payload.confirmation) return undefined;
  const { confirmation, call } = payload;
  const option =
    picked === undefined
      ? plainYes(confirmation)
      : confirmation.options.find((o) => o.value === picked);
  if (!option) return null;
  return {
    ...payload,
    call: {
      ...call,
      confirmation: { ...confirmation.replyTo, value: option.value },
    },
  };
}

const isSameCall = (
  request: ApprovalRequest,
  input: Omit<HeldToolRequest, 'askedBy'>,
): boolean =>
  request.payload.kind === 'tool' &&
  request.payload.sessionId === input.sessionId &&
  request.payload.agentId === input.agentId &&
  request.payload.call.name === input.call.name &&
  hasConfirmation(request) === (input.confirmation !== undefined) &&
  stableArgsKey(request.payload.call.arguments) ===
    stableArgsKey(input.call.arguments);
