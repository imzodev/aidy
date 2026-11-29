import { PROVIDER_PRESETS } from '@aidyagent/shared-types';
import type { AppConfig, ProviderConfig } from './types';

/**
 * The model a freshly configured provider should default to: its preset's
 * recommended model when enabled, otherwise its first enabled model.
 */
export function pickDefaultModel(provider: ProviderConfig): string | undefined {
  const enabled = provider.models.filter((m) => m.enabled !== false);
  const preset = PROVIDER_PRESETS.find((p) => p.id === provider.id);
  if (preset && enabled.some((m) => m.id === preset.recommendedModel)) {
    return preset.recommendedModel;
  }
  return enabled[0]?.id;
}

/**
 * Make sure the project default points at a configured provider. The chat
 * only opens once it does (see `needsProviderSetup` in App.tsx), so any save
 * that adds or edits a provider runs through this.
 *
 * A valid default is kept. A missing or stale default (its provider removed)
 * is replaced by the first enabled provider with an enabled model, preferring
 * `preferredProviderId` (the one just saved). Model-less agents get that
 * model stamped on, so the config carries an explicit "providerId/modelId".
 * Returns the config unchanged when no provider can serve as the default.
 */
export function ensureDefaultProvider(
  config: AppConfig,
  preferredProviderId?: string,
): AppConfig {
  const providers = config.providers ?? [];
  const { providerId, modelId } = config.defaults;
  if (providerId && modelId && providers.some((p) => p.id === providerId)) {
    return config;
  }

  const usable = providers.filter(
    (p) => p.enabled !== false && pickDefaultModel(p),
  );
  const chosen = usable.find((p) => p.id === preferredProviderId) ?? usable[0];
  const chosenModel = chosen && pickDefaultModel(chosen);
  if (!chosen || !chosenModel) return config;

  const model = `${chosen.id}/${chosenModel}`;
  return {
    ...config,
    defaults: {
      ...config.defaults,
      providerId: chosen.id,
      modelId: chosenModel,
    },
    agents: config.agents.map((a) => (a.model ? a : { ...a, model })),
  };
}
