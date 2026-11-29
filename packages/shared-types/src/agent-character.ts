/**
 * The agent's built-in 3D character: a small figure the user sees in chat
 * and in agent lists. It's described by a few named parts (not a mesh), so
 * it stays tiny in config and every client can draw it its own way.
 *
 * Agents with no `identity.character` get a stable default from their id
 * (see {@link defaultCharacterFor}), so existing agents need no migration.
 */

export const AGENT_CHARACTER_SHAPES = [
  'round',
  'tall',
  'square',
  'drop',
] as const;
export type AgentCharacterShape = (typeof AGENT_CHARACTER_SHAPES)[number];

export const AGENT_CHARACTER_EYES = [
  'dots',
  'ovals',
  'happy',
  'visor',
  'sleepy',
] as const;
export type AgentCharacterEyes = (typeof AGENT_CHARACTER_EYES)[number];

export const AGENT_CHARACTER_ACCESSORIES = [
  'none',
  'antenna',
  'headphones',
  'leaf',
  'halo',
  'cap',
] as const;
export type AgentCharacterAccessory =
  (typeof AGENT_CHARACTER_ACCESSORIES)[number];

export type AgentCharacter = {
  shape: AgentCharacterShape;
  /** 6-digit hex, e.g. "#007AFF". */
  bodyColor: `#${string}`;
  eyes: AgentCharacterEyes;
  accessory: AgentCharacterAccessory;
};

/** What the agent is doing, as the character shows it. */
export const AVATAR_MOODS = [
  'idle',
  'thinking',
  'talking',
  'working',
  'happy',
  'sad',
] as const;
export type AvatarMood = (typeof AVATAR_MOODS)[number];

/** Body colors offered by pickers (any 6-digit hex is accepted). */
export const AGENT_CHARACTER_COLORS: ReadonlyArray<{
  label: string;
  value: `#${string}`;
}> = [
  { label: 'Blue', value: '#007AFF' },
  { label: 'Teal', value: '#30B0C7' },
  { label: 'Green', value: '#34C759' },
  { label: 'Yellow', value: '#FFCC00' },
  { label: 'Orange', value: '#FF9500' },
  { label: 'Pink', value: '#FF2D55' },
  { label: 'Purple', value: '#AF52DE' },
  { label: 'Graphite', value: '#8E8E93' },
];

export type AgentCharacterPreset = {
  /** Stable id, accepted by the agent_set_appearance tool. */
  id: string;
  name: string;
  character: AgentCharacter;
};

export const AGENT_CHARACTER_PRESETS: readonly AgentCharacterPreset[] = [
  {
    id: 'spark',
    name: 'Spark',
    character: {
      shape: 'round',
      bodyColor: '#007AFF',
      eyes: 'ovals',
      accessory: 'antenna',
    },
  },
  {
    id: 'sprout',
    name: 'Sprout',
    character: {
      shape: 'drop',
      bodyColor: '#34C759',
      eyes: 'happy',
      accessory: 'leaf',
    },
  },
  {
    id: 'pilot',
    name: 'Pilot',
    character: {
      shape: 'square',
      bodyColor: '#FF9500',
      eyes: 'visor',
      accessory: 'headphones',
    },
  },
  {
    id: 'scholar',
    name: 'Scholar',
    character: {
      shape: 'tall',
      bodyColor: '#AF52DE',
      eyes: 'dots',
      accessory: 'cap',
    },
  },
  {
    id: 'halo',
    name: 'Halo',
    character: {
      shape: 'round',
      bodyColor: '#FFCC00',
      eyes: 'sleepy',
      accessory: 'halo',
    },
  },
  {
    id: 'wave',
    name: 'Wave',
    character: {
      shape: 'drop',
      bodyColor: '#30B0C7',
      eyes: 'ovals',
      accessory: 'none',
    },
  },
  {
    id: 'bloom',
    name: 'Bloom',
    character: {
      shape: 'round',
      bodyColor: '#FF2D55',
      eyes: 'happy',
      accessory: 'headphones',
    },
  },
  {
    id: 'bolt',
    name: 'Bolt',
    character: {
      shape: 'square',
      bodyColor: '#8E8E93',
      eyes: 'dots',
      accessory: 'antenna',
    },
  },
];

/** The preset with this id (case-insensitive), or undefined. */
export function findCharacterPreset(
  id: string,
): AgentCharacterPreset | undefined {
  const key = id.trim().toLowerCase();
  return AGENT_CHARACTER_PRESETS.find(
    (p) => p.id === key || p.name.toLowerCase() === key,
  );
}

/** FNV-1a, so the same agent id always picks the same preset. */
function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * A stable character for an agent that hasn't picked one: a preset chosen by
 * its id, tinted with its accent color when it has one.
 */
export function defaultCharacterFor(
  agentId: string,
  accentColor?: `#${string}`,
): AgentCharacter {
  const presets = AGENT_CHARACTER_PRESETS;
  const preset = presets[hashString(agentId) % presets.length] ?? presets[0];
  const base = preset
    ? preset.character
    : {
        shape: 'round' as const,
        bodyColor: '#007AFF' as const,
        eyes: 'ovals' as const,
        accessory: 'antenna' as const,
      };
  return accentColor ? { ...base, bodyColor: accentColor } : { ...base };
}

/** The character to draw for an agent: its own, else its default. */
export function resolveAgentCharacter(agent: {
  id: string;
  identity?:
    | { accentColor?: `#${string}`; character?: AgentCharacter | undefined }
    | undefined;
}): AgentCharacter {
  return (
    agent.identity?.character ??
    defaultCharacterFor(agent.id, agent.identity?.accentColor)
  );
}
