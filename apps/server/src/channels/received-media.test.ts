import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import { createDatabaseAdapter, type DatabaseAdapter } from '@aidyagent/db';
import { ok, type ModelRequest } from '@aidyagent/runtime';
import type {
  AudioClip,
  ChannelMedia,
  TranscriptionResult,
} from '@aidyagent/shared-types';
import { AgentRegistry } from '../agents/registry';
import { AttachmentService } from '../attachments/service';
import { makePdf } from '../documents/testing/make-pdf';
import type { ProviderServices } from '../providers';
import { SessionMessageService } from '../sessions/service';
import {
  clearSessionMapForTesting,
  handleInboundChannelMessage,
  type ChannelWorkflowTriggers,
} from './message-handler.js';

const logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
} as unknown as FastifyBaseLogger;

const PHOTO = Buffer.from('a photo');

function media(
  kind: ChannelMedia['kind'],
  mimeType: string,
  bytes: Uint8Array = PHOTO,
  name?: string,
): ChannelMedia {
  return {
    kind,
    mimeType,
    ...(name !== undefined && { name }),
    download: async () => bytes,
  };
}

/** Real database, files, sessions and channel handler; fake model and ears. */
describe('what customers send', { timeout: 30_000 }, () => {
  let dir: string;
  let db: DatabaseAdapter;
  let attachments: AttachmentService;
  let sessions: SessionMessageService;
  let requests: ModelRequest[];
  let transcribe: (clip: AudioClip) => Promise<TranscriptionResult>;

  beforeEach(async () => {
    clearSessionMapForTesting();
    dir = mkdtempSync(join(tmpdir(), 'aidy-media-'));
    db = await createDatabaseAdapter({
      kind: 'sqlite',
      sqlitePath: join(dir, 'test.db'),
    });
    attachments = new AttachmentService({
      repository: db.repositories.messageAttachments,
      baseDir: join(dir, 'attachments'),
    });
    requests = [];
    transcribe = async () => ({ ok: true, text: 'Do you deliver on Sunday?' });
    const agents = new AgentRegistry();
    agents.replaceAll([
      {
        id: 'support',
        name: 'Support',
        enabled: true,
        systemPrompt: 'Help.',
        model: 'mock/mock',
        version: 1,
      },
    ]);
    sessions = new SessionMessageService({
      agents,
      attachments,
      repositories: {
        sessions: db.repositories.sessions,
        messages: db.repositories.sessionMessages,
        runs: db.repositories.sessionRuns,
      },
      providers: {
        registry: { getDefault: vi.fn(), getEntry: vi.fn() },
        selection: {},
        invocation: {
          invoke: vi.fn(),
          invokeStream: async function* (request: ModelRequest) {
            requests.push({ ...request, messages: [...request.messages] });
            yield ok({ type: 'stream.content_delta', delta: 'Sure.' });
            yield ok({ type: 'stream.finished', finishReason: 'stop' });
          },
        },
      } as unknown as ProviderServices,
    });
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  const receive = (
    text: string,
    items: ChannelMedia[] = [],
    workflowTriggers?: ChannelWorkflowTriggers,
  ) =>
    handleInboundChannelMessage({
      channelType: 'whatsapp',
      senderId: '5215550002222',
      text,
      media: items,
      mediaServices: { attachments, transcribe: (clip) => transcribe(clip) },
      mediaSettleMs: 30,
      channelId: 'wa',
      agentId: 'support',
      allowlist: undefined,
      sessionService: sessions,
      logger,
      workflowTriggers,
      replyTarget: 'ana@s.whatsapp.net',
    });
  const asked = () => {
    const message = requests.at(-1)?.messages.at(-1);
    return message?.role === 'user' ? message : undefined;
  };
  const stored = async () => {
    const all = await db.repositories.sessions.list();
    return all[0]
      ? db.repositories.messageAttachments.listBySession(all[0].id)
      : [];
  };

  it('a photo reaches the model as a picture, with its caption', async () => {
    const reply = await receive('In blue?', [media('image', 'image/jpeg')]);
    expect(reply).toEqual({ text: 'Sure.', files: [] });
    expect(asked()?.content).toContain('In blue?');
    expect(asked()?.attachments).toEqual([
      {
        kind: 'image',
        mimeType: 'image/jpeg',
        data: PHOTO.toString('base64'),
      },
    ]);
    const [file] = await stored();
    expect(readFileSync(file?.storagePath ?? '')).toEqual(PHOTO);
    // The chat shows the photo and what was written, not the notes.
    const messages = await sessions.listMessages(file?.sessionId ?? '');
    expect(messages[0]?.content).toBe('In blue?');
  });

  it('an album and the question after it get one reply', async () => {
    const photo = () => media('image', 'image/jpeg');
    const replies = await Promise.all([
      receive('', [photo()]),
      receive('', [photo()]),
      receive('How much for both?'),
    ]);
    expect(replies.filter(Boolean)).toHaveLength(1);
    expect(requests).toHaveLength(1);
    expect(asked()?.attachments).toHaveLength(2);
    expect(asked()?.content).toContain('How much for both?');
    expect(await db.repositories.sessions.list()).toHaveLength(1);
  });

  it('a voice note is answered as if it had been written', async () => {
    await receive('', [media('audio', 'audio/ogg; codecs=opus')]);
    expect(asked()?.content).toContain('Do you deliver on Sunday?');
    expect(asked()?.attachments).toBeUndefined();
    expect((await stored())[0]?.kind).toBe('audio');
  });

  it('a voice note nobody can hear still gets an answer', async () => {
    transcribe = async () => ({ ok: false, reason: 'unavailable' });
    const reply = await receive('', [media('audio', 'audio/ogg')]);
    expect(reply?.text).toBe('Sure.');
    expect(asked()?.content).toContain('write it instead');
  });

  it('a PDF is read, and stays known later in the chat', async () => {
    const pdf = makePdf(['Invoice 42 for Ana']);
    await receive('', [
      media('document', 'application/pdf', pdf, 'invoice.pdf'),
    ]);
    expect(asked()?.content).toContain('Invoice 42 for Ana');
    expect(asked()?.content).toContain('<untrusted_content');
    await receive('What number was it?');
    expect(JSON.stringify(requests.at(-1)?.messages)).toContain(
      'Invoice 42 for Ana',
    );
  });

  it('a message that starts a workflow leaves no files behind', async () => {
    const handleChannelMessage = vi.fn(async () => 'On it.');
    const reply = await receive('quote this', [media('image', 'image/jpeg')], {
      handleChannelMessage,
    });
    expect(reply).toEqual({ text: 'On it.', files: [] });
    expect(requests).toHaveLength(0);
    expect(await stored()).toEqual([]);
  });
});
