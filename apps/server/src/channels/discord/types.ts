import type { FastifyBaseLogger } from 'fastify';
import type {
  ChannelApprovals,
  ChannelWorkflowTriggers,
  SessionRoute,
} from '../message-handler.js';
import type { SessionMessageService } from '../../sessions/service.js';

/**
 * Dependencies required by the Discord channel implementation.
 * Mirrors the registry-level deps; `authBaseDir` is unused by Discord (the bot
 * token comes from config) but kept for parity with other channels.
 */
export type DiscordChannelDeps = {
  sessionService: SessionMessageService;
  authBaseDir: string;
  logger: FastifyBaseLogger;
  /** Workflow triggers checked before a message goes to the agent. */
  getWorkflowTriggers?: () => ChannelWorkflowTriggers | undefined;
  /** Remember which chat a session replies to. */
  recordSessionRoute?: (route: SessionRoute) => Promise<void>;
  getApprovals?: () => ChannelApprovals | undefined;
  /** Checks a message just before it is sent, and may change it. */
  beforeSend?: (
    channelId: string,
    target: string,
    text: string,
  ) => Promise<string>;
  /** Told about every message sent, after it went out. */
  onSent?: (channelId: string, target: string, text: string) => void;
};
