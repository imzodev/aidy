import {
  createProviderError,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
  type ProviderResult,
  err,
} from '@aidyagent/runtime';
import {
  computeRetryDelayMs,
  DEFAULT_PROVIDER_RETRY_POLICY,
  type ProviderFallbackTarget,
  type ProviderRetryPolicy,
} from '@aidyagent/shared-types';
import type { ProviderRegistryService } from './registry';
import type { ProviderSelectionService } from './selection';
import { repairProviderHistory } from './history-repair.js';
import { createLogger } from '../lib/logger.js';

const log = createLogger('provider-invocation');

/**
 * Repair tool-call/tool-result adjacency in the request history before it
 * reaches the provider — see `history-repair.ts` for why a persisted
 * transcript can develop this shape and what "repair" means here. Applied
 * once, at this chokepoint, so every caller of `invoke`/`invokeStream`
 * (session submissions, the agentic dispatch loop, the planning service,
 * personality auto-fill, the provider test endpoint) is covered without
 * each one having to remember to call it.
 */
function repairRequestHistory(request: ModelRequest): ModelRequest {
  const { messages, diagnostics } = repairProviderHistory(request.messages);
  if (
    diagnostics.orphanToolResults > 0 ||
    diagnostics.strippedToolCallTurns > 0 ||
    diagnostics.deferredUserMessages > 0
  ) {
    log.warn('Repaired provider request history before sending', diagnostics);
  }
  return { ...request, messages };
}

/**
 * Waits for `ms`, returning false if the signal aborts first (a user Stop
 * must never be held up by a retry delay).
 */
function waitForRetry(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Whether another model could plausibly succeed where this one failed:
 * overload, outages and timeouts (after retries), a revoked key, or a model
 * that no longer exists. A bad request or a Stop would fail everywhere.
 */
function canFallBack(
  error: { code: string; retryable: boolean },
  signal: AbortSignal | undefined,
): boolean {
  if (signal?.aborted) return false;
  return (
    error.retryable ||
    error.code.startsWith('provider.auth') ||
    error.code === 'provider.model_not_found'
  );
}

/** The request to send to a backup model; its own reasoning setting is dropped. */
function fallbackCall(
  request: ModelRequest,
  options: InvocationOptions | undefined,
  target: ProviderFallbackTarget,
): [ModelRequest, InvocationOptions] {
  const { reasoningEffort: _dropped, ...rest } = request;
  return [
    { ...rest, model: target.modelId },
    {
      ...(options?.metadata && { metadata: options.metadata }),
      providerId: target.providerId,
      modelId: target.modelId,
    },
  ];
}

/**
 * Invocation options
 */
export type InvocationOptions = {
  /** Override provider ID */
  providerId?: string;
  /** Override model ID */
  modelId?: string;
  /** Request metadata */
  metadata?: Record<string, unknown>;
  /**
   * Backup models, tried in order when the first choice fails for a reason
   * another model could fix (after its retries are used up).
   */
  fallbacks?: ProviderFallbackTarget[];
};

/**
 * Model Invocation Service
 *
 * Orchestrates provider invocation through the normalized interface.
 * Handles both streaming and non-streaming paths.
 */
export class ModelInvocationService {
  private readonly retryPolicy: ProviderRetryPolicy;
  private readonly wait: (ms: number, signal?: AbortSignal) => Promise<boolean>;

  constructor(
    private readonly registry: ProviderRegistryService,
    private readonly selection: ProviderSelectionService,
    options?: {
      retry?: Partial<ProviderRetryPolicy>;
      /** Replaces the real delay; tests use it to avoid waiting. */
      wait?: (ms: number, signal?: AbortSignal) => Promise<boolean>;
    },
  ) {
    this.retryPolicy = { ...DEFAULT_PROVIDER_RETRY_POLICY, ...options?.retry };
    this.wait = options?.wait ?? waitForRetry;
  }

  /**
   * Milliseconds to wait before trying again after `error`, or undefined if
   * this failure should not be retried (not retryable, out of tries, the
   * provider asked for too long a wait, or the caller aborted).
   */
  private retryDelay(
    error: { retryable: boolean; retryAfterMs?: number },
    attempt: number,
    signal: AbortSignal | undefined,
  ): number | undefined {
    if (!error.retryable || signal?.aborted) return undefined;
    return computeRetryDelayMs(attempt, error.retryAfterMs, this.retryPolicy);
  }

  /**
   * Invoke a model (non-streaming), falling back to the listed backup models
   * if it fails in a way another model could get around.
   */
  async invoke(
    request: ModelRequest,
    options?: InvocationOptions,
  ): Promise<ProviderResult<ModelResponse>> {
    let result = await this.invokeTarget(request, options);
    for (const target of options?.fallbacks ?? []) {
      if (result.ok || !canFallBack(result.error, request.signal)) break;
      log.warn('Falling back to another model', {
        from: options?.modelId ?? request.model,
        to: `${target.providerId}/${target.modelId}`,
        code: result.error.code,
      });
      result = await this.invokeTarget(
        ...fallbackCall(request, options, target),
      );
    }
    return result;
  }

  private async invokeTarget(
    request: ModelRequest,
    options?: InvocationOptions,
  ): Promise<ProviderResult<ModelResponse>> {
    // Determine provider ID from options or request metadata
    const providerId =
      options?.providerId ??
      (request.metadata?.providerId as string | undefined);

    // Select provider and model
    const selectionResult = this.selection.select({
      ...(providerId !== undefined && { providerId }),
      modelId: options?.modelId ?? request.model,
      capabilities: request.stream
        ? ['streaming', 'text_generation']
        : ['text_generation'],
    });

    if (!selectionResult.ok) {
      return err(selectionResult.error);
    }

    const { provider, modelId } = selectionResult;

    // Check streaming capability if requested
    if (request.stream && !provider.hasCapability('streaming')) {
      return err(
        createProviderError(
          'provider.capability_unsupported',
          `Provider "${provider.descriptor.id}" does not support streaming`,
          { providerId: provider.descriptor.id, modelId },
        ),
      );
    }

    // Build the actual request with resolved model and repaired history
    const actualRequest: ModelRequest = {
      ...repairRequestHistory(request),
      model: modelId,
      metadata: {
        ...request.metadata,
        ...options?.metadata,
      },
    };

    for (let attempt = 1; ; attempt++) {
      let result: ProviderResult<ModelResponse>;
      try {
        // Invoke through the provider adapter
        result = await provider.invoke(actualRequest);
      } catch (error) {
        // Normalize unexpected errors
        return err(
          createProviderError(
            'provider.unknown',
            error instanceof Error ? error.message : 'Unknown invocation error',
            {
              cause: error,
              providerId: provider.descriptor.id,
              modelId,
            },
          ),
        );
      }
      if (result.ok) return result;
      const delay = this.retryDelay(result.error, attempt, request.signal);
      if (delay === undefined) return result;
      log.warn('Provider call failed; retrying', {
        providerId: provider.descriptor.id,
        modelId,
        code: result.error.code,
        attempt,
        delayMs: delay,
      });
      if (!(await this.wait(delay, request.signal))) return result;
    }
  }

  /**
   * Invoke a model (streaming). Falls back to a backup model only if the
   * stream failed before any output reached the caller.
   */
  async *invokeStream(
    request: ModelRequest,
    options?: InvocationOptions,
  ): AsyncIterable<ProviderResult<ModelStreamEvent>> {
    const fallbacks = options?.fallbacks ?? [];
    let next = 0;
    let call: [ModelRequest, InvocationOptions | undefined] = [
      request,
      options,
    ];
    for (;;) {
      let committed = false;
      let failure: ProviderResult<ModelStreamEvent> | undefined;
      for await (const event of this.streamTarget(...call)) {
        if (!event.ok) {
          failure = event;
          break;
        }
        committed = true;
        yield event;
      }
      const target = fallbacks[next];
      if (
        !failure ||
        failure.ok ||
        committed ||
        !target ||
        !canFallBack(failure.error, request.signal)
      ) {
        if (failure) yield failure;
        return;
      }
      log.warn('Falling back to another model', {
        from: options?.modelId ?? request.model,
        to: `${target.providerId}/${target.modelId}`,
        code: failure.error.code,
      });
      call = fallbackCall(request, options, target);
      next++;
    }
  }

  private async *streamTarget(
    request: ModelRequest,
    options?: InvocationOptions,
  ): AsyncIterable<ProviderResult<ModelStreamEvent>> {
    // Determine provider ID from options or request metadata
    const providerId =
      options?.providerId ??
      (request.metadata?.providerId as string | undefined);

    // Select provider and model
    const selectionResult = this.selection.select({
      ...(providerId !== undefined && { providerId }),
      modelId: options?.modelId ?? request.model,
      capabilities: ['streaming', 'text_generation'],
    });

    if (!selectionResult.ok) {
      yield err(selectionResult.error);
      return;
    }

    const { provider, modelId } = selectionResult;

    // Check streaming capability
    if (!provider.hasCapability('streaming')) {
      yield err(
        createProviderError(
          'provider.capability_unsupported',
          `Provider "${provider.descriptor.id}" does not support streaming`,
          { providerId: provider.descriptor.id, modelId },
        ),
      );
      return;
    }

    // Build the actual request with resolved model and repaired history
    const actualRequest: ModelRequest = {
      ...repairRequestHistory(request),
      model: modelId,
      stream: true,
      metadata: {
        ...request.metadata,
        ...options?.metadata,
      },
    };

    // A failure before the first event (connection refused, 429, 503) is
    // retried without the caller noticing. Once any event has been passed on
    // the stream is committed: retrying would repeat output.
    for (let attempt = 1; ; attempt++) {
      let committed = false;
      let failure: ProviderResult<ModelStreamEvent> | undefined;
      try {
        for await (const event of provider.invokeStream(actualRequest)) {
          if (!event.ok) {
            failure = event;
            break;
          }
          committed = true;
          yield event;
        }
      } catch (error) {
        // Yield normalized error for unexpected failures
        failure = err(
          createProviderError(
            'provider.stream_error',
            error instanceof Error ? error.message : 'Unknown stream error',
            {
              cause: error,
              providerId: provider.descriptor.id,
              modelId,
            },
          ),
        );
      }
      if (!failure || failure.ok) return;
      const delay = committed
        ? undefined
        : this.retryDelay(failure.error, attempt, request.signal);
      if (delay !== undefined) {
        log.warn('Provider stream failed before output; retrying', {
          providerId: provider.descriptor.id,
          modelId,
          code: failure.error.code,
          attempt,
          delayMs: delay,
        });
        if (await this.wait(delay, request.signal)) continue;
      }
      yield failure;
      return;
    }
  }

  /**
   * Get the registry instance
   */
  getRegistry(): ProviderRegistryService {
    return this.registry;
  }

  /**
   * Get the selection service instance
   */
  getSelection(): ProviderSelectionService {
    return this.selection;
  }
}

/**
 * Create a model invocation service
 */
export function createModelInvocation(
  registry: ProviderRegistryService,
  selection: ProviderSelectionService,
  options?: ConstructorParameters<typeof ModelInvocationService>[2],
): ModelInvocationService {
  return new ModelInvocationService(registry, selection, options);
}
