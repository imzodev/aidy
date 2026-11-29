import type { ModelOption } from '@aidyagent/shared-types';
import type { ProviderConfig } from './types';

/**
 * Every enabled model of every enabled provider, as picker options
 * ("providerId/modelId" values), in config order.
 */
export function listModelOptions(providers: ProviderConfig[]): ModelOption[] {
  const out: ModelOption[] = [];
  for (const p of providers) {
    if (p.enabled === false) continue;
    for (const m of p.models ?? []) {
      if (m.enabled !== false) {
        out.push({ label: `${m.name} (${p.name})`, value: `${p.id}/${m.id}` });
      }
    }
  }
  return out;
}
