import type {
  AudioClip,
  TranscriptionConfig,
  TranscriptionEndpoint,
  TranscriptionProviderSource,
  TranscriptionResult,
} from '@aidyagent/shared-types';
import {
  transcriptionProviders,
  transcriptionSupport,
} from '@aidyagent/shared-types';
import type { createLogger } from '../lib/logger.js';

const TIMEOUT_MS = 60_000;

/** Endpoints go by the file name to tell the format. */
const EXTENSIONS: Record<string, string> = {
  'audio/ogg': 'ogg',
  'audio/opus': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'm4a',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/webm': 'webm',
  'audio/flac': 'flac',
};

const CHAT_PROMPT =
  'Write down exactly what is said in this recording, in the language it is spoken in. Reply with only those words: no quotes, no comments and no translation. If nothing is said, reply with an empty message.';

export type TranscriptionServiceDeps = {
  getConfig: () => TranscriptionConfig | undefined;
  /** The providers that are turned on. */
  listProviders: () => TranscriptionProviderSource[];
  getEndpoint: (
    providerId: string,
  ) => Promise<TranscriptionEndpoint | undefined>;
  /** Asks a chat model that can hear. Rejects when it fails. */
  askModel: (request: {
    providerId: string;
    model?: string;
    prompt: string;
    audio: AudioClip;
  }) => Promise<string>;
  logger: ReturnType<typeof createLogger>;
  /** For tests. */
  fetch?: typeof fetch;
};

/** Writes down recordings with a provider the user has connected. */
export class TranscriptionService {
  constructor(private readonly deps: TranscriptionServiceDeps) {}

  /** The providers to try, best first. */
  private candidates(): TranscriptionProviderSource[] {
    const choice = this.deps.getConfig()?.provider ?? 'auto';
    if (choice === 'off') return [];
    const providers = this.deps.listProviders();
    if (choice === 'auto') return transcriptionProviders(providers);
    return providers.filter((p) => p.id === choice);
  }

  async transcribe(clip: AudioClip): Promise<TranscriptionResult> {
    const providers = this.candidates();
    if (providers.length === 0) return { ok: false, reason: 'unavailable' };
    for (const provider of providers) {
      try {
        return { ok: true, text: await this.transcribeWith(provider, clip) };
      } catch (err) {
        this.deps.logger.warn('Could not transcribe a recording', {
          providerId: provider.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return { ok: false, reason: 'failed' };
  }

  private async transcribeWith(
    provider: TranscriptionProviderSource,
    clip: AudioClip,
  ): Promise<string> {
    const choice = this.deps.getConfig();
    // A model set by hand belongs to the provider set by hand.
    const ownModel =
      choice?.provider === provider.id ? choice.model : undefined;
    const support = transcriptionSupport(provider);
    const model = ownModel ?? support?.model;
    if (support?.via === 'chat') {
      const text = await this.deps.askModel({
        providerId: provider.id,
        ...(model !== undefined && { model }),
        prompt: CHAT_PROMPT,
        audio: clip,
      });
      return text.trim();
    }
    // Any other OpenAI-compatible server can be picked, if its model is given.
    if (model === undefined) {
      throw new Error(
        `Set "transcription.model" to use the provider "${provider.id}"`,
      );
    }
    const endpoint = await this.deps.getEndpoint(provider.id);
    if (!endpoint) throw new Error('The provider has no address or key');
    return this.callEndpoint(endpoint, model, clip);
  }

  private async callEndpoint(
    endpoint: TranscriptionEndpoint,
    model: string,
    clip: AudioClip,
  ): Promise<string> {
    const mimeType = clip.mimeType.split(';')[0]?.trim() ?? clip.mimeType;
    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(clip.bytes)], { type: mimeType }),
      `recording.${EXTENSIONS[mimeType] ?? 'ogg'}`,
    );
    form.append('model', model);
    const response = await (this.deps.fetch ?? fetch)(
      `${endpoint.baseUrl.replace(/\/+$/, '')}/audio/transcriptions`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${endpoint.apiKey}` },
        body: form,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    const body = await response.text();
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${body.slice(0, 300)}`);
    }
    const text = (JSON.parse(body) as { text?: unknown }).text;
    if (typeof text !== 'string') throw new Error('The answer has no text');
    return text.trim();
  }
}
