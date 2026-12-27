import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MessageAttachment } from '@aidyagent/db';
import {
  createWorkspaceService,
  type WorkspaceService,
} from '../../workspace/service.js';
import { resolveChatFile } from './chat-file.js';

const CTX = { agentId: 'support', sessionId: 'chat-1' };

describe('resolveChatFile', () => {
  let dir: string;
  let workspace: WorkspaceService;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'aidy-chat-file-'));
    workspace = createWorkspaceService({ baseDir: join(dir, 'ws') });
    await workspace.ensureWorkspace(CTX.agentId);
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const resolve = (ref: string, name?: string, sessionId = 'chat-1') =>
    resolveChatFile(
      {
        workspace,
        getAttachments: () => ({
          findById: async (id) =>
            id === 'f1'
              ? ({
                  sessionId: 'chat-1',
                  storagePath: join(dir, 'f1.jpg'),
                  mimeType: 'image/jpeg',
                  name: 'receipt.jpg',
                } as MessageAttachment)
              : null,
        }),
      },
      { ...CTX, sessionId },
      ref,
      name,
    );

  it('finds a workspace file, with the name it should have', async () => {
    await workspace.writeFile(CTX.agentId, 'quotes/ana.pdf', '%PDF');
    const path = workspace.validatePath(CTX.agentId, 'quotes/ana.pdf');
    const mimeType = 'application/pdf';
    expect(await resolve('quotes/ana.pdf')).toEqual({
      ok: true,
      file: { path, mimeType, name: 'ana.pdf' },
    });
    expect(await resolve('quotes/ana.pdf', 'Quote.pdf')).toMatchObject({
      file: { name: 'Quote.pdf' },
    });
  });

  it('finds a file received in this chat, and no other chat’s', async () => {
    await writeFile(join(dir, 'f1.jpg'), 'photo');
    expect(await resolve('attachment:f1')).toMatchObject({
      ok: true,
      file: { name: 'receipt.jpg', mimeType: 'image/jpeg' },
    });
    expect((await resolve('attachment:f1', undefined, 'chat-2')).ok).toBe(
      false,
    );
    expect((await resolve('attachment:nope')).ok).toBe(false);
  });

  it('says why a file can’t be sent', async () => {
    await workspace.writeFile(CTX.agentId, 'notes.docx', 'x');
    const error = async (ref: string) => {
      const result = await resolve(ref);
      return result.ok ? '' : result.error;
    };
    expect(await error('missing.pdf')).toContain('File not found');
    expect(await error('notes.docx')).toContain('not a supported media file');
    expect(await error('../other/secret.pdf')).not.toBe('');
  });
});
