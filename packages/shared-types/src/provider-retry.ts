/**
 * How a model call is retried when the provider fails in a way that is worth
 * trying again (rate limit, overload, timeout, unavailable).
 */
export type ProviderRetryPolicy = {
  /** Total tries including the first; 1 turns retrying off. */
  maxAttempts: number;
  /** Delay before the first retry; doubles each time. */
  baseDelayMs: number;
  /** Longest wait between two tries. */
  maxDelayMs: number;
  /**
   * If the provider says to wait longer than this (Retry-After), don't wait:
   * give up on this provider so a fallback can take over.
   */
  maxRetryAfterMs: number;
};

export const DEFAULT_PROVIDER_RETRY_POLICY: ProviderRetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 1000,
  maxDelayMs: 20_000,
  maxRetryAfterMs: 60_000,
};

/**
 * Milliseconds to wait before the next try, or undefined to stop retrying.
 * `attempt` is the try that just failed (1 = the first).
 */
export function computeRetryDelayMs(
  attempt: number,
  retryAfterMs: number | undefined,
  policy: ProviderRetryPolicy,
  random: () => number = Math.random,
): number | undefined {
  if (attempt >= policy.maxAttempts) return undefined;
  if (retryAfterMs !== undefined) {
    return retryAfterMs > policy.maxRetryAfterMs ? undefined : retryAfterMs;
  }
  const backoff = Math.min(
    policy.baseDelayMs * 2 ** (attempt - 1),
    policy.maxDelayMs,
  );
  // Full jitter on the upper half, so parallel runs don't retry in lockstep.
  return Math.round(backoff / 2 + (backoff / 2) * random());
}

/** A backup model to try when an agent's own model keeps failing. */
export type ProviderFallbackTarget = {
  providerId: string;
  modelId: string;
};

/**
 * Parses "providerId/modelId". Only the first slash separates the two, since
 * some model ids contain slashes (e.g. "openrouter/anthropic/claude-x").
 */
export function parseFallbackModel(
  value: string,
): ProviderFallbackTarget | undefined {
  const slash = value.indexOf('/');
  if (slash <= 0 || slash === value.length - 1) return undefined;
  return {
    providerId: value.slice(0, slash),
    modelId: value.slice(slash + 1),
  };
}

/** Most backup models an agent may list. */
export const MAX_FALLBACK_MODELS = 3;
