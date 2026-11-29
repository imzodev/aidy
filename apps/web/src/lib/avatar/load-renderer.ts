/**
 * The light, always-bundled side of the avatar: decides whether 3D is
 * possible, loads the three.js chunk on first use, and caches snapshots.
 */
import type { AgentCharacter, AvatarTheme } from '@aidyagent/shared-types';

let webglSupport: boolean | undefined;

/** Whether this browser can draw WebGL (false in tests and old browsers). */
export function supportsWebGL(): boolean {
  if (webglSupport !== undefined) return webglSupport;
  try {
    webglSupport =
      typeof window !== 'undefined' &&
      typeof window.WebGL2RenderingContext !== 'undefined' &&
      !!document.createElement('canvas').getContext('webgl2');
  } catch {
    webglSupport = false;
  }
  return webglSupport;
}

let rendererModule: Promise<typeof import('./renderer')> | undefined;

/** The three.js renderer chunk, loaded once. */
export function loadRenderer(): Promise<typeof import('./renderer')> {
  rendererModule ??= import('./renderer');
  return rendererModule;
}

// Bump when the character's look changes, so stale cached stills are dropped.
const SNAPSHOT_VERSION = 2;
const STORAGE_PREFIX = `aidy.avatar.v${SNAPSHOT_VERSION}.`;
const memory = new Map<string, string>();
const pending = new Map<string, Promise<string>>();

export function snapshotKey(
  character: AgentCharacter,
  theme: AvatarTheme,
): string {
  return [
    character.shape,
    character.bodyColor.toLowerCase(),
    character.eyes,
    character.accessory,
    theme,
  ].join('.');
}

/** A cached still of the character, rendering it on first request. */
export async function getSnapshot(
  character: AgentCharacter,
  theme: AvatarTheme,
): Promise<string> {
  const key = snapshotKey(character, theme);
  const cached = memory.get(key);
  if (cached) return cached;
  try {
    const stored = localStorage.getItem(STORAGE_PREFIX + key);
    if (stored) {
      memory.set(key, stored);
      return stored;
    }
  } catch {
    // Storage blocked (private mode); render instead.
  }
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;

  const job = (async () => {
    const { renderSnapshot } = await loadRenderer();
    const url = renderSnapshot(character, theme);
    memory.set(key, url);
    try {
      localStorage.setItem(STORAGE_PREFIX + key, url);
    } catch {
      // Quota full: the in-memory copy still serves this session.
    }
    return url;
  })();
  pending.set(key, job);
  try {
    return await job;
  } finally {
    pending.delete(key);
  }
}
