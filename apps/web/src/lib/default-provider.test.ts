import { describe, it, expect } from 'vitest';
import { ensureDefaultProvider, pickDefaultModel } from './default-provider';
import type { AppConfig, ProviderConfig } from './types';

const provider = (
  id: string,
  models: Array<{ id: string; enabled?: boolean }>,
  enabled = true,
): ProviderConfig =>
  ({ id, name: id, enabled, models }) as unknown as ProviderConfig;

const config = (
  defaults: AppConfig['defaults'],
  providers: ProviderConfig[],
  agents: Array<{ id: string; model?: string }> = [{ id: 'default' }],
): AppConfig =>
  ({
    version: 1,
    defaults,
    providers,
    agents,
    execution: {},
  }) as unknown as AppConfig;

describe('pickDefaultModel', () => {
  it('prefers the preset’s recommended model, else the first enabled one', () => {
    expect(
      pickDefaultModel(
        provider('minimax', [
          { id: 'MiniMax-M3' },
          { id: 'MiniMax-M3.1-Flash' },
        ]),
      ),
    ).toBe('MiniMax-M3.1-Flash');
    expect(
      pickDefaultModel(
        provider('custom', [{ id: 'a', enabled: false }, { id: 'b' }]),
      ),
    ).toBe('b');
    expect(pickDefaultModel(provider('custom', []))).toBeUndefined();
  });
});

describe('ensureDefaultProvider', () => {
  it('sets a missing default from the saved provider and stamps model-less agents', () => {
    const result = ensureDefaultProvider(
      config({ agentId: 'default' }, [
        provider('minimax', [{ id: 'MiniMax-M3' }]),
      ]),
      'minimax',
    );
    expect(result.defaults).toMatchObject({
      agentId: 'default',
      providerId: 'minimax',
      modelId: 'MiniMax-M3',
    });
    expect(result.agents[0]?.model).toBe('minimax/MiniMax-M3');
  });

  it('repairs a default whose provider was removed', () => {
    const result = ensureDefaultProvider(
      config({ agentId: 'default', providerId: 'openai', modelId: 'gpt-4o' }, [
        provider('minimax', [{ id: 'MiniMax-M3' }]),
      ]),
    );
    expect(result.defaults.providerId).toBe('minimax');
  });

  it('keeps a valid default and agents that already have a model', () => {
    const cfg = config(
      { agentId: 'default', providerId: 'openai', modelId: 'gpt-4o' },
      [
        provider('openai', [{ id: 'gpt-4o' }]),
        provider('minimax', [{ id: 'm' }]),
      ],
      [{ id: 'default', model: 'openai/gpt-4o' }],
    );
    expect(ensureDefaultProvider(cfg, 'minimax')).toBe(cfg);
  });

  it('skips disabled providers and ones with no enabled model', () => {
    const cfg = config({ agentId: 'default' }, [
      provider('off', [{ id: 'x' }], false),
      provider('empty', [{ id: 'y', enabled: false }]),
    ]);
    expect(ensureDefaultProvider(cfg)).toBe(cfg);
  });
});
