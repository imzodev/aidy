/** Turning voice notes into text, with a provider the user already connected. */

/**
 * `auto` = the first connected provider that can do it, `off` = never, or the
 * id of a provider.
 */
export type TranscriptionProviderChoice = 'auto' | 'off' | (string & {});

export type TranscriptionConfig = {
  provider?: TranscriptionProviderChoice | undefined;
  /** Overrides the model picked for the provider. */
  model?: string | undefined;
};

/** The parts of a provider's configuration that tell whether it can do it. */
export type TranscriptionProviderSource = {
  id: string;
  vendorFamily: string;
  baseUrl?: string | undefined;
};

export type TranscriptionSupport = {
  /**
   * `endpoint` = OpenAI's `/audio/transcriptions`, which others copied.
   * `chat` = the audio goes to a chat model that can hear.
   */
  via: 'endpoint' | 'chat';
  /** Absent for `chat`: the provider's own default model is used. */
  model?: string;
};

export type AudioClip = {
  bytes: Uint8Array;
  mimeType: string;
};

export type TranscriptionResult =
  | { ok: true; text: string }
  | {
      ok: false;
      /** `unavailable` = turned off, or no provider can do it. */
      reason: 'unavailable' | 'failed';
    };

export type TranscriptionEndpoint = { baseUrl: string; apiKey: string };

/**
 * By address and not by id, since people name their own providers. The models
 * are each service's current one for recordings; OpenAI's older ones
 * (`whisper-1`, `gpt-4o-transcribe`) shut down in February 2027.
 */
const ENDPOINT_MODELS: ReadonlyArray<readonly [host: string, model: string]> = [
  ['api.openai.com', 'gpt-transcribe'],
  ['api.groq.com', 'whisper-large-v3-turbo'],
  ['openrouter.ai', 'openai/whisper-large-v3'],
];

const hostOf = (baseUrl: string | undefined): string | undefined => {
  if (!baseUrl) return undefined;
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return undefined;
  }
};

/** How a provider can write down a recording, or undefined if it can't. */
export function transcriptionSupport(
  provider: TranscriptionProviderSource,
): TranscriptionSupport | undefined {
  if (provider.vendorFamily === 'gemini') return { via: 'chat' };
  if (provider.vendorFamily !== 'openai-compatible') return undefined;
  // OpenAI's address is the default when none is set.
  const host =
    provider.baseUrl === undefined && provider.id === 'openai'
      ? 'api.openai.com'
      : hostOf(provider.baseUrl);
  const known = ENDPOINT_MODELS.find(([h]) => h === host);
  return known && { via: 'endpoint', model: known[1] };
}

/** Providers that can do it, in the order `auto` tries them. */
export function transcriptionProviders<T extends TranscriptionProviderSource>(
  providers: readonly T[],
): T[] {
  const rank = (provider: T): number => {
    const support = transcriptionSupport(provider);
    if (support?.via === 'chat') return ENDPOINT_MODELS.length;
    return ENDPOINT_MODELS.findIndex(([, model]) => model === support?.model);
  };
  return providers
    .filter((p) => transcriptionSupport(p) !== undefined)
    .sort((a, b) => rank(a) - rank(b));
}
