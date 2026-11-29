import { describe, it, expect, vi } from 'vitest';
import type { AgentIdentity } from '@aidyagent/shared-types';
import { createAgentSetAppearanceTool } from './set-appearance.js';
import type { AgentRegistry } from '../../agents/registry.js';

function makeRegistry(identity?: AgentIdentity) {
  const updateAgentIdentity = vi.fn();
  const registry = {
    getAgent: vi.fn((id: string) =>
      id === 'me' ? { id: 'me', name: 'Me', identity } : undefined,
    ),
    updateAgentIdentity,
  } as unknown as AgentRegistry;
  return { registry, updateAgentIdentity };
}

describe('agent_set_appearance tool', () => {
  it('applies a preset to the calling agent only', async () => {
    const { registry, updateAgentIdentity } = makeRegistry();
    const tool = createAgentSetAppearanceTool(registry);
    const result = await tool.execute({ preset: 'sprout' }, { agentId: 'me' });
    expect(result.ok).toBe(true);
    expect(updateAgentIdentity).toHaveBeenCalledTimes(1);
    const [agentId, identity] = updateAgentIdentity.mock.calls[0] ?? [];
    expect(agentId).toBe('me');
    expect(identity.character).toEqual({
      shape: 'drop',
      bodyColor: '#34C759',
      eyes: 'happy',
      accessory: 'leaf',
    });
    expect(identity.emoji).toBe('🤖');
  });

  it('merges field changes into the existing look and keeps other identity fields', async () => {
    const { registry, updateAgentIdentity } = makeRegistry({
      emoji: '🦊',
      accentColor: '#FF9500',
      avatar: { kind: 'image', url: 'https://example.com/a.png' },
      character: {
        shape: 'round',
        bodyColor: '#007AFF',
        eyes: 'dots',
        accessory: 'none',
      },
    });
    const tool = createAgentSetAppearanceTool(registry);
    await tool.execute({ accessory: 'halo' }, { agentId: 'me' });
    const identity = updateAgentIdentity.mock.calls[0]?.[1];
    expect(identity).toMatchObject({
      emoji: '🦊',
      accentColor: '#FF9500',
      avatar: { kind: 'image' },
      character: { shape: 'round', eyes: 'dots', accessory: 'halo' },
    });
  });

  it('rejects unknown presets and invalid parts without saving', async () => {
    const { registry, updateAgentIdentity } = makeRegistry();
    const tool = createAgentSetAppearanceTool(registry);
    expect(
      (await tool.execute({ preset: 'dragon' }, { agentId: 'me' })).ok,
    ).toBe(false);
    expect((await tool.execute({ eyes: 'lasers' }, { agentId: 'me' })).ok).toBe(
      false,
    );
    expect(
      (await tool.execute({ bodyColor: 'blue' }, { agentId: 'me' })).ok,
    ).toBe(false);
    expect(updateAgentIdentity).not.toHaveBeenCalled();
  });
});
