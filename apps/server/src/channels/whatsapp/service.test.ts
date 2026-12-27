/**
 * WhatsApp Service Tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FastifyBaseLogger } from 'fastify';
import type { WhatsAppChannelConfig } from '@aidyagent/config';
import type { WhatsAppChannelDeps } from './types.js';

// Mock baileys before importing service
vi.mock('@whiskeysockets/baileys', () => {
  const mockSocket = {
    ev: {
      on: vi.fn(),
      off: vi.fn(),
    },
    on: vi.fn(),
    off: vi.fn(),
    sendText: vi.fn(),
    patch: vi.fn(),
    sendMessage: vi.fn(async () => ({ key: { id: 'm1' } })),
  };
  return {
    default: vi.fn(() => mockSocket),
    DisconnectReason: {},
    downloadMediaMessage: vi.fn(async function* () {}),
    fetchLatestWaWebVersion: vi
      .fn()
      .mockResolvedValue({ version: [2, 3000, 1056616254], isLatest: true }),
    fetchLatestBaileysVersion: vi
      .fn()
      .mockResolvedValue({ version: [2, 3000, 1035194821] }),
  };
});

vi.mock('./auth-store.js', () => ({
  createWhatsAppAuthStore: vi.fn().mockResolvedValue({
    state: { creds: {}, keys: {} },
    saveCreds: vi.fn(),
  }),
}));

describe('WhatsAppChannel', () => {
  let mockLogger: FastifyBaseLogger;
  let mockConfig: WhatsAppChannelConfig;
  let mockDeps: WhatsAppChannelDeps;

  beforeEach(() => {
    vi.clearAllMocks();
    mockLogger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    } as unknown as FastifyBaseLogger;

    mockConfig = {
      type: 'whatsapp',
      id: 'test-channel',
      agentId: 'test-agent',
      enabled: true,
      stripThinking: true,
    };

    mockDeps = {
      logger: mockLogger,
      authBaseDir: '/tmp/test-auth',
      sessionService: {} as WhatsAppChannelDeps['sessionService'],
    };
  });

  describe('constructor', () => {
    it('should set channel id and agentId from config', async () => {
      const { WhatsAppChannel } = await import('./service.js');
      const channel = new WhatsAppChannel(mockConfig, mockDeps);

      expect(channel.id).toBe('test-channel');
      expect(channel.type).toBe('whatsapp');
    });
  });

  describe('connect', () => {
    it('should create socket with correct browser configuration', async () => {
      const { WhatsAppChannel } = await import('./service.js');
      const { default: makeWASocket } = await import('@whiskeysockets/baileys');

      const channel = new WhatsAppChannel(mockConfig, mockDeps);
      await channel.connect();

      expect(makeWASocket).toHaveBeenCalledWith(
        expect.objectContaining({
          browser: ['Aidy', '1.0.0', 'Ubuntu'],
        }),
      );
    });

    it('should not create socket if already connected', async () => {
      const { WhatsAppChannel } = await import('./service.js');
      const { default: makeWASocket } = await import('@whiskeysockets/baileys');

      const channel = new WhatsAppChannel(mockConfig, mockDeps);
      await channel.connect();
      await channel.connect();

      expect(makeWASocket).toHaveBeenCalledTimes(1);
    });

    it('should create socket with browser name Aidy', async () => {
      const { WhatsAppChannel } = await import('./service.js');
      const { default: makeWASocket } = await import('@whiskeysockets/baileys');

      const channel = new WhatsAppChannel(mockConfig, mockDeps);
      await channel.connect();

      // Verify the browser configuration was passed
      expect(makeWASocket).toHaveBeenCalledWith(
        expect.objectContaining({
          browser: expect.arrayContaining(['Aidy']),
        }),
      );
    });
  });

  describe('send', () => {
    it('sends the text as checked, and reports it as sent', async () => {
      const { WhatsAppChannel } = await import('./service.js');
      const { default: makeSocket } = await import('@whiskeysockets/baileys');
      const onSent = vi.fn();
      const channel = new WhatsAppChannel(mockConfig, {
        ...mockDeps,
        beforeSend: async (_channel, _target, text) => `${text} (checked)`,
        onSent,
      });
      await channel.connect();
      const socket = vi.mocked(makeSocket).mock.results[0]?.value as {
        ev: { on: ReturnType<typeof vi.fn> };
        sendMessage: ReturnType<typeof vi.fn>;
      };
      const onUpdate = socket.ev.on.mock.calls.find(
        ([event]) => event === 'connection.update',
      )?.[1] as (update: { connection: string }) => Promise<void>;
      expect(await channel.send('+52 155', 'Hi')).toBe(false);
      expect(onSent).not.toHaveBeenCalled();

      await onUpdate({ connection: 'open' });
      expect(await channel.send('+52 155', 'Hi')).toBe(true);
      const jid = '52155@s.whatsapp.net';
      expect(socket.sendMessage).toHaveBeenCalledWith(jid, {
        text: 'Hi (checked)',
      });
      expect(onSent).toHaveBeenCalledWith('test-channel', jid, 'Hi (checked)');
    });
  });

  describe('photos and files', () => {
    const jid = '5215550002222@s.whatsapp.net';

    async function connected(deps: Partial<WhatsAppChannelDeps>) {
      const { WhatsAppChannel } = await import('./service.js');
      const { default: makeSocket } = await import('@whiskeysockets/baileys');
      const channel = new WhatsAppChannel(mockConfig, { ...mockDeps, ...deps });
      await channel.connect();
      const socket = vi.mocked(makeSocket).mock.results[0]?.value as {
        ev: { on: ReturnType<typeof vi.fn> };
        sendMessage: ReturnType<typeof vi.fn>;
      };
      const emit = async (event: string, payload: unknown) => {
        for (const [name, handle] of socket.ev.on.mock.calls) {
          if (name === event) await handle(payload);
        }
      };
      await emit('connection.update', { connection: 'open' });
      return { channel, socket, emit };
    }

    it('reads a photo, and sends the reply and then its files', async () => {
      const { downloadMediaMessage } = await import('@whiskeysockets/baileys');
      vi.mocked(downloadMediaMessage).mockImplementation((async () =>
        (async function* () {
          yield new Uint8Array([1, 2]);
          yield new Uint8Array([3]);
        })()) as never);
      const saveFile = vi.fn(async (_file: { bytes: Uint8Array }) => ({
        id: 'f1',
      }));
      const submit = vi.fn(async (_input: Record<string, unknown>) => ({
        ok: true as const,
        assistantMessage: { content: 'Here is the price list.' },
        files: [
          { path: '/w/prices.pdf', mimeType: 'application/pdf', name: 'p.pdf' },
        ],
      }));
      const onSent = vi.fn();
      const { socket, emit } = await connected({
        onSent,
        sessionService: {
          listSessions: async () => [],
          createSession: async () => ({ id: 's1' }),
          submitMessageNonStreaming: submit,
        } as unknown as WhatsAppChannelDeps['sessionService'],
        mediaServices: {
          attachments: {
            saveFile,
            bytesReceivedSince: async () => 0,
            delete: async () => true,
          } as unknown as NonNullable<
            WhatsAppChannelDeps['mediaServices']
          >['attachments'],
        },
      });
      await emit('messages.upsert', {
        type: 'notify',
        messages: [
          {
            key: { id: 'in1', remoteJid: jid, fromMe: false },
            message: {
              imageMessage: { mimetype: 'image/jpeg', caption: 'How much?' },
            },
          },
          // A sticker: nothing to answer.
          {
            key: { id: 'in2', remoteJid: jid, fromMe: false },
            message: { stickerMessage: {} },
          },
          // A contact's story and a followed channel: not written to Aidy.
          ...['status@broadcast', '1203@newsletter'].map((remoteJid) => ({
            key: { id: remoteJid, remoteJid, participant: jid, fromMe: false },
            message: { imageMessage: { mimetype: 'image/jpeg' } },
          })),
        ],
      });
      expect(saveFile.mock.calls[0]?.[0].bytes).toEqual(Buffer.from([1, 2, 3]));
      expect(submit).toHaveBeenCalledTimes(1);
      expect(submit.mock.calls[0]?.[0]).toMatchObject({
        content: 'How much?',
        attachmentIds: ['f1'],
      });
      expect(socket.sendMessage.mock.calls).toEqual([
        [jid, { text: 'Here is the price list.' }],
        [
          jid,
          {
            document: { url: '/w/prices.pdf' },
            mimetype: 'application/pdf',
            fileName: 'p.pdf',
          },
        ],
      ]);
      expect(onSent.mock.calls.map((call) => call[2])).toEqual([
        'Here is the price list.',
        '',
      ]);
    });

    it('says when a file could not be sent', async () => {
      const { channel, socket } = await connected({});
      const file = { path: '/w/a.png', mimeType: 'image/png', name: 'a.png' };
      expect(await channel.sendFile('+52 1 555 000 2222', file)).toBe(true);
      expect(socket.sendMessage).toHaveBeenLastCalledWith(jid, {
        image: { url: '/w/a.png' },
        mimetype: 'image/png',
      });
      socket.sendMessage.mockRejectedValueOnce(new Error('no such file'));
      expect(await channel.sendFile(jid, file)).toBe(false);
    });
  });

  describe('disconnect', () => {
    it('should handle disconnect when not connected without error', async () => {
      const { WhatsAppChannel } = await import('./service.js');

      const channel = new WhatsAppChannel(mockConfig, mockDeps);
      // Should not throw when disconnecting without a socket
      await expect(channel.disconnect()).resolves.toBeUndefined();
    });
  });
});
