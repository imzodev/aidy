import type { FastifyBaseLogger } from 'fastify';
import type { ChannelMedia, ChannelReply } from '@aidyagent/shared-types';
import type { SessionMessageService } from '../../sessions/service.js';
import {
  handleInboundChannelMessage,
  type ChannelApprovals,
  type ChannelMediaServices,
  type ChannelWorkflowTriggers,
  type SessionRoute,
} from '../message-handler.js';

/** One-to-one chats have a phone number or a LID; groups end in `@g.us`. */
const isDirectChat = (jid: string | undefined): boolean =>
  /@(s\.whatsapp\.net|lid)$/.test(jid ?? '');

// Re-export so existing WhatsApp callers/tests keep importing from here.
export { clearSessionMapForTesting } from '../message-handler.js';

/**
 * Handle an inbound WhatsApp message.
 *
 * Thin adapter over the channel-agnostic {@link handleInboundChannelMessage}:
 * maps WhatsApp's `waId` to the generic `senderId` and pins the channel type
 * to `whatsapp` (so session keys stay `whatsapp:<channelId>:<waId>`, unchanged
 * from before the shared handler was extracted).
 *
 * Zero Baileys imports — fully unit-testable in isolation.
 */
export async function handleInboundWhatsAppMessage(params: {
  waId: string;
  /**
   * All id forms the sender may be matched against in the allowlist (phone
   * number and/or LID). Defaults to `[waId]` when omitted.
   */
  candidateIds?: string[];
  text: string;
  media?: ChannelMedia[] | undefined;
  mediaServices?: ChannelMediaServices | undefined;
  channelId: string;
  agentId: string;
  allowlist: string[] | undefined;
  /** See {@link handleInboundChannelMessage}'s `stripThinking` param. */
  stripThinking?: boolean;
  sessionService: Pick<
    SessionMessageService,
    'listSessions' | 'createSession' | 'submitMessageNonStreaming'
  >;
  logger: FastifyBaseLogger;
  workflowTriggers?: ChannelWorkflowTriggers | undefined;
  /** Chat JID replies go to. */
  replyTarget?: string;
  recordRoute?: ((route: SessionRoute) => Promise<void>) | undefined;
  approvals?: ChannelApprovals | undefined;
}): Promise<ChannelReply | null> {
  return handleInboundChannelMessage({
    channelType: 'whatsapp',
    senderId: params.waId,
    ...(params.candidateIds ? { candidateIds: params.candidateIds } : {}),
    text: params.text,
    media: params.media,
    mediaServices: params.mediaServices,
    channelId: params.channelId,
    agentId: params.agentId,
    allowlist: params.allowlist,
    // Can't assign `stripThinking: params.stripThinking` directly: with
    // `exactOptionalPropertyTypes`, an explicit `undefined` is a different
    // type than an omitted key, so the conditional spread is load-bearing,
    // not redundant with `handleInboundChannelMessage`'s own default.
    ...(params.stripThinking !== undefined
      ? { stripThinking: params.stripThinking }
      : {}),
    sessionService: params.sessionService,
    logger: params.logger,
    workflowTriggers: params.workflowTriggers,
    recordRoute: params.recordRoute,
    approvals: params.approvals,
    direct: isDirectChat(params.replyTarget),
    ...(params.replyTarget ? { replyTarget: params.replyTarget } : {}),
  });
}
