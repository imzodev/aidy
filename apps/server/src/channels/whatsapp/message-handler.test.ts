import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  handleInboundWhatsAppMessage,
  clearSessionMapForTesting,
} from './message-handler.js';
import type { OutgoingChannelFile } from '@aidyagent/shared-types';
import type { SessionRecord } from '../../types.js';

const mockSessionService = {
  listSessions: vi.fn<() => Promise<SessionRecord[]>>(),
  createSession: vi.fn<() => Promise<SessionRecord>>(),
  submitMessageNonStreaming: vi.fn<
    () => Promise<
      | {
          ok: true;
          assistantMessage: { content: string };
          files: OutgoingChannelFile[];
        }
      | { ok: false; error: { code: string; message: string } }
    >
  >(),
};

const mockLogger = {
  debug: vi.fn<() => void>(),
  info: vi.fn<() => void>(),
  warn: vi.fn<() => void>(),
  error: vi.fn<(err: unknown) => void>(),
};

const baseParams = {
  waId: '15551234567',
  text: 'Hello agent',
  channelId: 'personal',
  agentId: 'my-agent',
  allowlist: undefined as string[] | undefined,
  sessionService: mockSessionService,
  logger: mockLogger as unknown as import('fastify').FastifyBaseLogger,
};

beforeEach(() => {
  vi.clearAllMocks();
  clearSessionMapForTesting();
  mockSessionService.listSessions.mockResolvedValue([]);
  mockSessionService.createSession.mockResolvedValue({
    id: 'session-123',
    title: 'whatsapp:personal:15551234567',
    createdAt: new Date().toISOString(),
  });
  mockSessionService.submitMessageNonStreaming.mockResolvedValue({
    ok: true,
    files: [],
    assistantMessage: { content: 'Hello human!' },
  });
});

describe('handleInboundWhatsAppMessage', () => {
  it('returns agent reply text for allowed sender', async () => {
    const reply = await handleInboundWhatsAppMessage({
      ...baseParams,
      allowlist: ['15551234567'],
    });
    expect(reply?.text).toBe('Hello human!');
  });

  it('allows sender when any candidate id matches the allowlist (LID addressing)', async () => {
    const reply = await handleInboundWhatsAppMessage({
      ...baseParams,
      waId: '15551234567',
      // Message arrived via LID; phone number is one of the candidate ids.
      candidateIds: ['111222333', '15551234567'],
      allowlist: ['15551234567'],
    });
    expect(reply?.text).toBe('Hello human!');
    expect(mockSessionService.submitMessageNonStreaming).toHaveBeenCalled();
  });

  it('rejects message when no candidate id matches the allowlist', async () => {
    const reply = await handleInboundWhatsAppMessage({
      ...baseParams,
      waId: '111222333',
      candidateIds: ['111222333'],
      allowlist: ['15551234567'],
    });
    expect(reply).toBeNull();
    expect(mockSessionService.submitMessageNonStreaming).not.toHaveBeenCalled();
  });

  it('rejects message when sender not in allowlist', async () => {
    const reply = await handleInboundWhatsAppMessage({
      ...baseParams,
      allowlist: ['99999999'],
    });
    expect(reply).toBeNull();
    expect(mockSessionService.submitMessageNonStreaming).not.toHaveBeenCalled();
  });

  it('allows everyone when allowlist is empty (matches UI: leave empty to allow all)', async () => {
    const reply = await handleInboundWhatsAppMessage({
      ...baseParams,
      allowlist: [],
    });
    expect(reply?.text).toBe('Hello human!');
    expect(mockSessionService.submitMessageNonStreaming).toHaveBeenCalled();
  });

  it('allows everyone when allowlist is undefined', async () => {
    const reply = await handleInboundWhatsAppMessage({
      ...baseParams,
      allowlist: undefined,
    });
    expect(reply?.text).toBe('Hello human!');
    expect(mockSessionService.submitMessageNonStreaming).toHaveBeenCalled();
  });

  it('tells one-to-one chats from groups, where anyone could answer', async () => {
    const seen: Array<[string, boolean]> = [];
    for (const replyTarget of [
      '15551234567@s.whatsapp.net',
      '99887766@lid',
      '120363@g.us',
      '15551234567@broadcast',
    ]) {
      await handleInboundWhatsAppMessage({
        ...baseParams,
        replyTarget,
        approvals: {
          handleAnswer: async (m) => {
            seen.push([m.target, m.direct]);
            return null;
          },
          driverOf: (m) => (m.direct ? 'owner_chat' : 'customer_chat'),
        },
      });
    }
    expect(seen).toEqual([
      ['15551234567@s.whatsapp.net', true],
      ['99887766@lid', true],
      ['120363@g.us', false],
      ['15551234567@broadcast', false],
    ]);
    expect(
      mockSessionService.submitMessageNonStreaming,
    ).toHaveBeenLastCalledWith(
      expect.objectContaining({ driver: 'customer_chat' }),
    );
  });

  it('an answer to an approval request never reaches the agent', async () => {
    const approvals = (reply: string) => ({
      handleAnswer: async () => reply,
      driverOf: () => 'owner_chat' as const,
    });
    for (const reply of ['Approved', '']) {
      expect(
        await handleInboundWhatsAppMessage({
          ...baseParams,
          allowlist: ['someone-else'],
          approvals: approvals(reply),
        }),
      ).toEqual({ text: reply, files: [] });
    }
    expect(mockSessionService.submitMessageNonStreaming).not.toHaveBeenCalled();
  });

  it('answers as usual when the approval check fails', async () => {
    const reply = await handleInboundWhatsAppMessage({
      ...baseParams,
      approvals: {
        handleAnswer: async () => {
          throw new Error('database is locked');
        },
        driverOf: () => 'customer_chat',
      },
    });
    expect(reply?.text).toBe('Hello human!');
  });

  it('returns null and logs error when agent invocation fails', async () => {
    mockSessionService.submitMessageNonStreaming.mockResolvedValue({
      ok: false,
      error: { code: 'provider.error', message: 'timeout' },
    });
    const reply = await handleInboundWhatsAppMessage({
      ...baseParams,
      allowlist: ['15551234567'],
    });
    expect(reply).toBeNull();
    expect(mockLogger.error).toHaveBeenCalled();
  });

  it('reuses existing session on second message from same sender', async () => {
    mockSessionService.listSessions.mockResolvedValueOnce([
      {
        id: 'existing-session',
        title: 'whatsapp:personal:15551234567',
        createdAt: new Date().toISOString(),
      },
    ]);
    await handleInboundWhatsAppMessage({
      ...baseParams,
      allowlist: ['15551234567'],
    });
    expect(mockSessionService.createSession).not.toHaveBeenCalled();
    expect(mockSessionService.submitMessageNonStreaming).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'existing-session' }),
    );
  });
});
