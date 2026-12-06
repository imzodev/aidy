import { describe, it, expect } from 'vitest';
import {
  ok,
  err,
  createProviderError,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
  type ProviderErrorCode,
  type ProviderResult,
} from '@aidyagent/runtime';
import { computeRetryDelayMs } from '@aidyagent/shared-types';
import { createProviderRegistry } from './registry';
import { createProviderSelection } from './selection';
import { createModelInvocation } from './invocation';

const request: ModelRequest = {
  model: 'm',
  messages: [{ role: 'user', content: 'hi' }],
};

const response = (req: ModelRequest): ModelResponse => ({
  id: 'r',
  model: req.model,
  providerId: 'p',
  content: 'done',
  usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
  finishReason: 'stop',
  created: new Date().toISOString(),
});

const started = (model: string): ModelStreamEvent => ({
  type: 'stream.started',
  timestamp: new Date().toISOString(),
  id: 's',
  model,
  providerId: 'p',
});

/** A provider whose n-th call follows `script[n]` (the last entry repeats). */
function scripted(script: Array<ProviderErrorCode | 'ok' | 'ok-then-error'>) {
  let calls = 0;
  const next = () => script[Math.min(calls++, script.length - 1)]!;
  const fail = (code: ProviderErrorCode, retryAfterMs?: number) =>
    createProviderError(code, 'boom', {
      providerId: 'p',
      ...(retryAfterMs !== undefined && { retryAfterMs }),
    });
  const provider: ModelProvider = {
    descriptor: {
      id: 'p',
      name: 'P',
      capabilities: ['text_generation', 'streaming'],
      vendorFamily: 'test',
    },
    listModels: async () => ok([]),
    getModel: async () =>
      ok({ id: 'm', providerId: 'p', name: 'm', capabilities: [] }),
    hasCapability: () => true,
    invoke: async (req): Promise<ProviderResult<ModelResponse>> => {
      const step = next();
      return step === 'ok'
        ? ok(response(req))
        : err(fail(step as ProviderErrorCode));
    },
    invokeStream: async function* (req) {
      const step = next();
      if (step === 'ok' || step === 'ok-then-error') {
        yield ok(started(req.model));
        if (step === 'ok-then-error') yield err(fail('provider.unavailable'));
        return;
      }
      yield err(fail(step));
    },
  };
  return { provider, calls: () => calls };
}

function setup(script: Parameters<typeof scripted>[0], retry = {}) {
  const registry = createProviderRegistry();
  const selection = createProviderSelection(registry);
  const s = scripted(script);
  registry.register(s.provider);
  registry.setDefault({ providerId: 'p', modelId: 'm' });
  const waits: number[] = [];
  const invocation = createModelInvocation(registry, selection, {
    retry,
    wait: async (ms) => {
      waits.push(ms);
      return true;
    },
  });
  return { invocation, waits, calls: s.calls };
}

async function collect(it: AsyncIterable<ProviderResult<ModelStreamEvent>>) {
  const out: ProviderResult<ModelStreamEvent>[] = [];
  for await (const e of it) out.push(e);
  return out;
}

describe('invoke retry', () => {
  it('retries a transient failure and returns the eventual success', async () => {
    const { invocation, waits, calls } = setup([
      'provider.rate_limited',
      'provider.unavailable',
      'ok',
    ]);
    const result = await invocation.invoke(request);
    expect(result.ok).toBe(true);
    expect(calls()).toBe(3);
    expect(waits).toHaveLength(2);
  });

  it('gives up after maxAttempts and returns the last error', async () => {
    const { invocation, calls } = setup(['provider.unavailable'], {
      maxAttempts: 2,
    });
    const result = await invocation.invoke(request);
    expect(result.ok).toBe(false);
    expect(calls()).toBe(2);
  });

  it('does not retry errors that will not change', async () => {
    const { invocation, calls } = setup(['provider.auth.invalid', 'ok']);
    const result = await invocation.invoke(request);
    expect(result.ok).toBe(false);
    expect(calls()).toBe(1);
  });

  it('does not retry once the caller has aborted', async () => {
    const { invocation, calls } = setup(['provider.timeout', 'ok']);
    const controller = new AbortController();
    controller.abort();
    const result = await invocation.invoke({
      ...request,
      signal: controller.signal,
    });
    expect(result.ok).toBe(false);
    expect(calls()).toBe(1);
  });

  it('stops when the wait is cut short by an abort', async () => {
    const registry = createProviderRegistry();
    const selection = createProviderSelection(registry);
    const s = scripted(['provider.rate_limited', 'ok']);
    registry.register(s.provider);
    registry.setDefault({ providerId: 'p', modelId: 'm' });
    const invocation = createModelInvocation(registry, selection, {
      wait: async () => false,
    });
    const result = await invocation.invoke(request);
    expect(result.ok).toBe(false);
    expect(s.calls()).toBe(1);
  });
});

describe('invokeStream retry', () => {
  it('retries a failure before any output without the caller seeing it', async () => {
    const { invocation, calls } = setup(['provider.unavailable', 'ok']);
    const events = await collect(invocation.invokeStream(request));
    expect(events.every((e) => e.ok)).toBe(true);
    expect(events).toHaveLength(1);
    expect(calls()).toBe(2);
  });

  it('does not retry once output has started', async () => {
    const { invocation, calls } = setup(['ok-then-error', 'ok']);
    const events = await collect(invocation.invokeStream(request));
    expect(events.map((e) => e.ok)).toEqual([true, false]);
    expect(calls()).toBe(1);
  });

  it('surfaces the error when every attempt fails', async () => {
    const { invocation, calls } = setup(['provider.model_overloaded']);
    const events = await collect(invocation.invokeStream(request));
    expect(events).toHaveLength(1);
    expect(events[0]!.ok).toBe(false);
    expect(calls()).toBe(3);
  });
});

describe('computeRetryDelayMs', () => {
  const policy = {
    maxAttempts: 4,
    baseDelayMs: 1000,
    maxDelayMs: 5000,
    maxRetryAfterMs: 10_000,
  };
  it('doubles, caps, and stops at maxAttempts', () => {
    const top = () => 1;
    expect(computeRetryDelayMs(1, undefined, policy, top)).toBe(1000);
    expect(computeRetryDelayMs(2, undefined, policy, top)).toBe(2000);
    expect(computeRetryDelayMs(3, undefined, policy, top)).toBe(4000);
    expect(computeRetryDelayMs(4, undefined, policy, top)).toBeUndefined();
    expect(computeRetryDelayMs(1, undefined, policy, () => 0)).toBe(500);
  });
  it('honours Retry-After unless it is too long', () => {
    expect(computeRetryDelayMs(1, 3000, policy)).toBe(3000);
    expect(computeRetryDelayMs(1, 30_000, policy)).toBeUndefined();
  });
});

describe('model fallback', () => {
  function chain(primary: Parameters<typeof scripted>[0]) {
    const registry = createProviderRegistry();
    const selection = createProviderSelection(registry);
    const a = scripted(primary);
    const b = scripted(['ok']);
    const named = (p: ModelProvider, id: string): ModelProvider => ({
      ...p,
      descriptor: { ...p.descriptor, id },
    });
    registry.register(named(a.provider, 'p'));
    registry.register(named(b.provider, 'backup'));
    registry.setDefault({ providerId: 'p', modelId: 'm' });
    const invocation = createModelInvocation(registry, selection, {
      retry: { maxAttempts: 1 },
      wait: async () => true,
    });
    return { invocation, primary: a.calls, backup: b.calls };
  }
  const fallbacks = [{ providerId: 'backup', modelId: 'm' }];

  it('uses the backup when the primary is overloaded', async () => {
    const { invocation, primary, backup } = chain([
      'provider.model_overloaded',
    ]);
    const result = await invocation.invoke(request, { fallbacks });
    expect(result.ok).toBe(true);
    expect(primary()).toBe(1);
    expect(backup()).toBe(1);
  });

  it('does not use the backup for a request that is simply wrong', async () => {
    const { invocation, backup } = chain(['provider.invalid_request']);
    const result = await invocation.invoke(request, { fallbacks });
    expect(result.ok).toBe(false);
    expect(backup()).toBe(0);
  });

  it('falls back from a stream that failed before output', async () => {
    const { invocation, backup } = chain(['provider.unavailable']);
    const events = await collect(
      invocation.invokeStream(request, { fallbacks }),
    );
    expect(events.every((e) => e.ok)).toBe(true);
    expect(backup()).toBe(1);
  });

  it('does not switch models once output has started', async () => {
    const { invocation, backup } = chain(['ok-then-error']);
    const events = await collect(
      invocation.invokeStream(request, { fallbacks }),
    );
    expect(events.map((e) => e.ok)).toEqual([true, false]);
    expect(backup()).toBe(0);
  });

  it('returns the last error when every backup fails too', async () => {
    const { invocation } = chain(['provider.unavailable']);
    const result = await invocation.invoke(request, {
      fallbacks: [{ providerId: 'p', modelId: 'm' }],
    });
    expect(result.ok).toBe(false);
  });
});
