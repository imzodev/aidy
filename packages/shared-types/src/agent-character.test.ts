import { describe, it, expect } from 'vitest';
import {
  AGENT_CHARACTER_ACCESSORIES,
  AGENT_CHARACTER_EYES,
  AGENT_CHARACTER_PRESETS,
  AGENT_CHARACTER_SHAPES,
  defaultCharacterFor,
  findCharacterPreset,
  resolveAgentCharacter,
} from './agent-character.js';
import { isAgentIdentityHexColor } from './agents.js';

describe('agent character', () => {
  it('has valid, uniquely named presets', () => {
    const ids = new Set<string>();
    for (const preset of AGENT_CHARACTER_PRESETS) {
      expect(ids.has(preset.id)).toBe(false);
      ids.add(preset.id);
      const c = preset.character;
      expect(AGENT_CHARACTER_SHAPES).toContain(c.shape);
      expect(AGENT_CHARACTER_EYES).toContain(c.eyes);
      expect(AGENT_CHARACTER_ACCESSORIES).toContain(c.accessory);
      expect(isAgentIdentityHexColor(c.bodyColor)).toBe(true);
    }
  });

  it('gives an agent the same default every time', () => {
    expect(defaultCharacterFor('research-bot')).toEqual(
      defaultCharacterFor('research-bot'),
    );
  });

  it('tints the default with the accent color', () => {
    expect(defaultCharacterFor('a', '#123456').bodyColor).toBe('#123456');
  });

  it('prefers the agent’s own character', () => {
    const own = {
      shape: 'tall',
      bodyColor: '#FF0000',
      eyes: 'visor',
      accessory: 'cap',
    } as const;
    expect(
      resolveAgentCharacter({
        id: 'x',
        identity: { accentColor: '#000000', character: own },
      }),
    ).toEqual(own);
    expect(resolveAgentCharacter({ id: 'x' })).toEqual(
      defaultCharacterFor('x'),
    );
  });

  it('finds presets by id or name, ignoring case', () => {
    expect(findCharacterPreset('SPROUT')?.id).toBe('sprout');
    expect(findCharacterPreset('Halo')?.id).toBe('halo');
    expect(findCharacterPreset('nope')).toBeUndefined();
  });
});
