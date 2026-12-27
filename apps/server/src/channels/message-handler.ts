import type { FastifyBaseLogger } from 'fastify';
import type { SessionMessageService } from '../sessions/service.js';
import type { AttachmentService } from '../attachments/service.js';
import { stripThinking as stripThinkingBlocks } from '../lib/message.js';
import {
  CHANNEL_MEDIA_BYTES_PER_DAY,
  type AudioClip,
  type ChannelMedia,
  type ChannelReply,
  type IncomingChannelMessage,
  type MessageMediaNotes,
  type PreparedMessage,
  type RunDriver,
  type TranscriptionResult,
} from '@aidyagent/shared-types';
import { ChatInbox } from './inbox.js';
import { prepareMessage } from './incoming-media.js';

/**
 * Photos sent together arrive one by one, and often a question follows. Wait
 * this long after a file for the rest.
 */
const MEDIA_SETTLE_MS = 2_500;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Build a session key namespaced by channel type, channel id, and sender.
 * The type prefix keeps sessions from different channels (e.g. `whatsapp:` vs
 * `discord:`) from colliding in the shared session map / session titles.
 */
export function buildChannelSessionKey(
  channelType: string,
  channelId: string,
  senderId: string,
): string {
  return `${channelType}:${channelId}:${senderId}`;
}

/**
 * In-memory session key → sessionId map.
 * Survives across messages within a server process.
 * On server restart the map is rebuilt from existing sessions via listSessions().
 */
class SessionMap {
  private readonly map = new Map<string, string>();

  get(key: string): string | undefined {
    return this.map.get(key);
  }

  set(key: string, sessionId: string): void {
    this.map.set(key, sessionId);
  }

  /** Reset all entries — for testing only */
  clear(): void {
    this.map.clear();
  }
}

/** Session keys being looked up, so messages sent together share a session. */
const lookups = new Map<string, Promise<string>>();

const inbox = new ChatInbox<PreparedMessage>();

// Singleton — shared across all channels' message handling within one process.
// Keys are namespaced by channel type (see buildChannelSessionKey), so sharing
// is safe across channels.
const sessionMap = new SessionMap();

/** Reset the session map — for testing only */
export function clearSessionMapForTesting(): void {
  sessionMap.clear();
}

/**
 * Find existing session ID by session title, or create a new session.
 * Results are cached in module-level sessionMap.
 */
function findOrCreateSession(
  sessionKey: string,
  sessionService: Pick<SessionMessageService, 'listSessions' | 'createSession'>,
): Promise<string> {
  const running = lookups.get(sessionKey);
  if (running) return running;
  const lookup = lookUpSession(sessionKey, sessionService).finally(() =>
    lookups.delete(sessionKey),
  );
  lookups.set(sessionKey, lookup);
  return lookup;
}

async function lookUpSession(
  sessionKey: string,
  sessionService: Pick<SessionMessageService, 'listSessions' | 'createSession'>,
): Promise<string> {
  // Check in-memory cache first
  const cached = sessionMap.get(sessionKey);
  if (cached) return cached;

  // Try to find existing session by title (listSessions returns sessions with id + title)
  const sessions = await sessionService.listSessions();
  const sessionsArr = sessions as Array<{ id: string; title: string }>;
  const existing = sessionsArr.find((s) => s.title === sessionKey);

  if (existing) {
    sessionMap.set(sessionKey, existing.id);
    return existing.id;
  }

  // Create new session
  const created = await sessionService.createSession(sessionKey);
  const id = (created as { id: string }).id;
  sessionMap.set(sessionKey, id);
  return id;
}

/**
 * Lets a channel message start a workflow instead of going to the chat
 * agent (implemented by WorkflowTriggerService). Returns the reply to send
 * when a trigger matched, or null to carry on as a normal chat.
 */
export type ChannelWorkflowTriggers = {
  handleChannelMessage(message: {
    channelId: string;
    senderIds: string[];
    text: string;
    replyTarget: string;
  }): Promise<string | null>;
};

/**
 * Approvals in a chat (implemented by ApprovalService and AssistantService).
 */
export type ChannelApprovals = {
  /**
   * Handles the owner's answer to an approval request. Returns the reply (''
   * for none), or null when the message is ordinary chat.
   */
  handleAnswer(message: IncomingChannelMessage): Promise<string | null>;
  /** Whether the owner or someone else wrote it. */
  driverOf(message: IncomingChannelMessage): RunDriver;
};

/** What it takes to receive photos, voice notes and files. */
export type ChannelMediaServices = {
  attachments: Pick<
    AttachmentService,
    'saveFile' | 'bytesReceivedSince' | 'delete'
  >;
  transcribe?: ((clip: AudioClip) => Promise<TranscriptionResult>) | undefined;
};

/** Where a channel conversation's replies go (see `session_channels`). */
export type SessionRoute = {
  sessionId: string;
  channelId: string;
  channelType: string;
  target: string;
  senderId: string;
};

/**
 * Handle an inbound message from any channel.
 *
 * Single responsibility: translate an inbound message into a session
 * interaction and return the reply (or null if there is none: rejected,
 * errored, or answered together with another message).
 * Channel-agnostic — no transport (Baileys, discord.js, …) imports — so it is
 * fully unit-testable in isolation and shared by every channel.
 */
export async function handleInboundChannelMessage(params: {
  /** Channel type, used for the session-key prefix and log context. */
  channelType: string;
  /** Stable id of the sender (session key + default allowlist candidate). */
  senderId: string;
  /**
   * Id forms the sender may be matched against in the allowlist. Defaults to
   * `[senderId]` when omitted (WhatsApp passes phone + LID forms).
   */
  candidateIds?: string[];
  text: string;
  /** What came with the text, or instead of it. */
  media?: ChannelMedia[] | undefined;
  /** Without it, files are ignored. */
  mediaServices?: ChannelMediaServices | undefined;
  /** For tests. */
  mediaSettleMs?: number;
  channelId: string;
  agentId: string;
  allowlist: string[] | undefined;
  /**
   * Strip `<think>...</think>`-style reasoning blocks from the reply before
   * returning it. Defaults to `true` (see `stripThinkingSchema` in
   * `@aidyagent/config`, whose default this mirrors for callers that omit it,
   * e.g. tests).
   */
  stripThinking?: boolean;
  sessionService: Pick<
    SessionMessageService,
    'listSessions' | 'createSession' | 'submitMessageNonStreaming'
  >;
  logger: FastifyBaseLogger;
  /** Workflow triggers to check before the message goes to the agent. */
  workflowTriggers?: ChannelWorkflowTriggers | undefined;
  /** The chat a reply goes to; needed for workflow triggers. */
  replyTarget?: string;
  /** Remember which chat this session replies to (for later messages). */
  recordRoute?: ((route: SessionRoute) => Promise<void>) | undefined;
  approvals?: ChannelApprovals | undefined;
  /** A one-to-one chat. Only there can the owner be told from others. */
  direct?: boolean;
}): Promise<ChannelReply | null> {
  const {
    channelType,
    senderId,
    text,
    channelId,
    agentId,
    allowlist,
    stripThinking = true,
    sessionService,
    logger,
    mediaServices,
  } = params;
  const media = mediaServices ? (params.media ?? []) : [];
  const candidateIds = params.candidateIds?.length
    ? params.candidateIds
    : [senderId];
  logger.debug(
    {
      channelType,
      senderId,
      candidateIds,
      text,
      media: media.map((m) => m.kind),
      channelId,
      agentId,
      allowlist,
    },
    `${channelType}: message received`,
  );
  const incoming: IncomingChannelMessage = {
    channelId,
    senderIds: candidateIds,
    target: params.replyTarget ?? '',
    direct: params.direct === true,
    text,
  };
  // 0. The owner's answer to an approval request never reaches an agent.
  //    Before the allowlist, since the owner may not be on it. Only what they
  //    typed counts: a voice note can be misheard.
  if (params.approvals && media.length === 0) {
    try {
      const reply = await params.approvals.handleAnswer(incoming);
      if (reply !== null) return { text: reply, files: [] };
    } catch (err) {
      logger.error(
        { err, channelType, channelId },
        `${channelType}: approval answer check failed; answering as chat`,
      );
    }
  }

  // 1. Allowlist gate. An empty/absent allowlist allows everyone — matching
  //    the channel UI ("leave empty to allow everyone"). A non-empty allowlist
  //    restricts to the listed ids, matched against any of the sender's id
  //    forms.
  if (allowlist?.length && !candidateIds.some((id) => allowlist.includes(id))) {
    // Logged at info (not debug) so an operator can see exactly which id
    // arrived and add it to the allowlist if a message is being dropped.
    logger.info(
      { channelType, senderId, candidateIds, channelId },
      `${channelType}: message rejected by allowlist`,
    );
    return null;
  }

  if (!text && media.length === 0) return null;

  const sessionKey = buildChannelSessionKey(channelType, channelId, senderId);

  // 2. Fetch what came with it and hear voice notes. A message that then
  //    matches a workflow trigger starts that workflow instead of being
  //    answered by the chat agent.
  let triggered: string | null = null;
  const read = async (): Promise<PreparedMessage | null> => {
    const message =
      mediaServices && media.length > 0
        ? await receiveMedia({
            text,
            media,
            sessionId: await findOrCreateSession(sessionKey, sessionService),
            services: mediaServices,
            logger,
          })
        : { text, attachmentIds: [], notes: [], covered: [] };
    if (params.workflowTriggers && params.replyTarget && message.text) {
      try {
        triggered = await params.workflowTriggers.handleChannelMessage({
          channelId,
          senderIds: candidateIds,
          text: message.text,
          replyTarget: params.replyTarget,
        });
      } catch (err) {
        // A broken trigger must not stop the channel from answering.
        logger.error(
          { err, channelType, channelId },
          `${channelType}: workflow trigger check failed; answering as chat`,
        );
      }
      if (triggered !== null) {
        // The workflow gets only the text, so nothing uses the files.
        for (const id of message.attachmentIds) {
          await mediaServices?.attachments.delete(id).catch(() => false);
        }
        return null;
      }
    }
    if (media.length > 0) await settled;
    return message;
  };
  const settled =
    media.length > 0
      ? new Promise<void>((resolve) =>
          setTimeout(resolve, params.mediaSettleMs ?? MEDIA_SETTLE_MS),
        )
      : undefined;
  const ready = read().catch((err: unknown) => {
    logger.error(
      { err, channelType, channelId },
      `${channelType}: could not read what came with a message`,
    );
    return text ? { text, attachmentIds: [], notes: [], covered: [] } : null;
  });

  // 3. One turn at a time per chat, with everything that is waiting. Keyed by
  //    the reply's chat too: the same person may write in a DM and a server.
  const reply = await inbox.turn(
    `${sessionKey}|${params.replyTarget ?? ''}`,
    ready,
    (messages) => answer(messages),
  );
  return triggered !== null ? { text: triggered, files: [] } : reply;

  async function answer(
    messages: PreparedMessage[],
  ): Promise<ChannelReply | null> {
    const sessionId = await findOrCreateSession(sessionKey, sessionService);
    if (params.recordRoute && params.replyTarget) {
      // Best-effort: a reminder later in this conversation needs it, but a
      // failure here must not stop the reply.
      await params
        .recordRoute({
          sessionId,
          channelId,
          channelType,
          target: params.replyTarget,
          senderId,
        })
        .catch((err: unknown) =>
          logger.warn(
            { err, channelId },
            `${channelType}: couldn't record chat route`,
          ),
        );
    }

    // 4. Submit message (non-streaming — channel needs full reply text)
    const attachmentIds = messages.flatMap((m) => m.attachmentIds);
    const mediaNotes: MessageMediaNotes = {
      notes: messages.flatMap((m) => m.notes),
      covered: messages.flatMap((m) => m.covered),
    };
    const result = await sessionService.submitMessageNonStreaming({
      sessionId,
      role: 'user',
      content: messages
        .map((m) => m.text)
        .filter(Boolean)
        .join('\n'),
      agentId,
      resumable: 'channel',
      ...(attachmentIds.length > 0 && { attachmentIds }),
      ...(mediaNotes.notes.length > 0 && { mediaNotes }),
      ...(params.approvals && { driver: params.approvals.driverOf(incoming) }),
    });

    if (!result.ok) {
      logger.error(
        { error: result.error, sessionId, channelId, channelType },
        `${channelType}: agent invocation failed`,
      );
      return null;
    }

    const content = result.assistantMessage?.content ?? null;
    if (content === null) return null;
    const files = result.files;
    if (!stripThinking) return { text: content, files };

    const stripped = stripThinkingBlocks(content);
    if (!stripped && content.trim()) {
      // The entire reply was a <think> block with no visible answer left after
      // stripping. Callers treat an empty string as "nothing to send" and drop
      // it, so log here — otherwise the dropped reply leaves no trace at all.
      logger.warn(
        { channelType, senderId, channelId },
        `${channelType}: reply was entirely a <think> block; nothing to send`,
      );
    }
    return { text: stripped, files };
  }
}

/** Stores the files of a message under its session. */
function receiveMedia(input: {
  text: string;
  media: ChannelMedia[];
  sessionId: string;
  services: ChannelMediaServices;
  logger: FastifyBaseLogger;
}): Promise<PreparedMessage> {
  const { text, media, sessionId, services, logger } = input;
  return prepareMessage(
    { text, media },
    {
      transcribe: services.transcribe,
      roomLeft: async () =>
        CHANNEL_MEDIA_BYTES_PER_DAY -
        (await services.attachments.bytesReceivedSince(
          sessionId,
          new Date(Date.now() - DAY_MS),
        )),
      save: async (file) =>
        (await services.attachments.saveFile({ sessionId, ...file })).id,
      logger,
    },
  );
}
