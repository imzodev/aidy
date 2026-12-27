import { describe, expect, it, vi } from 'vitest';
import type {
  TranscriptionConfig,
  TranscriptionProviderSource,
} from '@aidyagent/shared-types';
import { createLogger } from '../lib/logger.js';
import { TranscriptionService } from './service.js';

const OPENAI = { id: 'openai', vendorFamily: 'openai-compatible' };
const GROQ = {
  id: 'my-groq',
  vendorFamily: 'openai-compatible',
  baseUrl: 'https://api.groq.com/openai/v1',
};
const GEMINI = { id: 'gemini', vendorFamily: 'gemini' };
const LOCAL = {
  id: 'local',
  vendorFamily: 'openai-compatible',
  baseUrl: 'http://localhost:8000/v1/',
};
const CLIP = {
  bytes: new Uint8Array([1, 2, 3]),
  mimeType: 'audio/ogg; codecs=opus',
};

function setUp(
  providers: TranscriptionProviderSource[],
  config?: TranscriptionConfig,
) {
  const request = vi.fn<typeof fetch>(async () =>
    Response.json({ text: ' Two chairs, please ' }),
  );
  const askModel = vi.fn(async () => 'Dos sillas');
  const service = new TranscriptionService({
    getConfig: () => config,
    listProviders: () => providers,
    getEndpoint: async (id) => ({
      baseUrl:
        providers.find((p) => p.id === id)?.baseUrl ??
        'https://api.openai.com/v1',
      apiKey: `key-of-${id}`,
    }),
    askModel,
    logger: createLogger('test'),
    fetch: request,
  });
  const form = (call = 0) => request.mock.calls[call]?.[1]?.body as FormData;
  return { service, request, askModel, form };
}

describe('TranscriptionService', () => {
  it('sends the recording to the best connected provider', async () => {
    const { service, request, form } = setUp([GEMINI, GROQ, OPENAI]);
    expect(await service.transcribe(CLIP)).toEqual({
      ok: true,
      text: 'Two chairs, please',
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[0]).toBe(
      'https://api.openai.com/v1/audio/transcriptions',
    );
    expect(request.mock.calls[0]?.[1]?.headers).toEqual({
      Authorization: 'Bearer key-of-openai',
    });
    expect(form().get('model')).toBe('gpt-transcribe');
    const file = form().get('file') as File;
    expect([file.name, file.type, file.size]).toEqual([
      'recording.ogg',
      'audio/ogg',
      3,
    ]);
  });

  it('tries the next provider when one fails', async () => {
    const { service, request, askModel, form } = setUp([OPENAI, GROQ, GEMINI]);
    request.mockImplementation(
      async () => new Response('no credit', { status: 429 }),
    );
    expect(await service.transcribe(CLIP)).toEqual({
      ok: true,
      text: 'Dos sillas',
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(form(1).get('model')).toBe('whisper-large-v3-turbo');
    expect(askModel).toHaveBeenCalledWith(
      expect.objectContaining({ providerId: 'gemini', audio: CLIP }),
    );
  });

  it('says why there is no text', async () => {
    const chat = { id: 'anthropic', vendorFamily: 'anthropic' };
    expect(await setUp([chat, LOCAL]).service.transcribe(CLIP)).toEqual({
      ok: false,
      reason: 'unavailable',
    });
    const off = setUp([OPENAI], { provider: 'off' });
    expect(await off.service.transcribe(CLIP)).toEqual({
      ok: false,
      reason: 'unavailable',
    });
    expect(off.request).not.toHaveBeenCalled();
    const failing = setUp([OPENAI]);
    failing.request.mockRejectedValue(new Error('offline'));
    expect(await failing.service.transcribe(CLIP)).toEqual({
      ok: false,
      reason: 'failed',
    });
  });

  it('uses only the provider and model that were picked', async () => {
    const picked = { provider: 'local', model: 'whisper-small' };
    const { service, request, form } = setUp([OPENAI, LOCAL], picked);
    expect((await service.transcribe(CLIP)).ok).toBe(true);
    expect(request.mock.calls[0]?.[0]).toBe(
      'http://localhost:8000/v1/audio/transcriptions',
    );
    expect(form().get('model')).toBe('whisper-small');
    // Without a model there is nothing to ask that server for.
    const bare = setUp([OPENAI, LOCAL], { provider: 'local' });
    expect((await bare.service.transcribe(CLIP)).ok).toBe(false);
    expect(bare.request).not.toHaveBeenCalled();
  });
});
