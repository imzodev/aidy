/**
 * Contracts of the web app's 3D avatar (apps/web/src/lib/avatar and
 * components/avatar). Pure data so they can live here with the rest of the
 * shared types; the renderer itself (three.js) stays in the web app.
 */
import type { AgentCharacter, AvatarMood } from './agent-character.js';
import type { AgentIdentity } from './agents.js';

export type AvatarTheme = 'light' | 'dark';

/** The part of an agent the avatar needs. */
export type AvatarAgent = {
  id: string;
  name: string;
  identity?: AgentIdentity | undefined;
};

/** Props of <AgentAvatar>. */
export type AgentAvatarProps = {
  agent: AvatarAgent | undefined;
  /** Rendered size in CSS pixels (square). */
  size: number;
  /** Animate in a live canvas; otherwise a cached still image. */
  live?: boolean;
  mood?: AvatarMood;
  /** Overrides the agent's own character (editor preview). */
  character?: AgentCharacter;
  class?: string;
  /** Click handler (the editor cycles moods on click). */
  onClick?: () => void;
};

/** Props of the Agents page's appearance editor. */
export type AppearanceEditorProps = {
  agent: AvatarAgent;
  saving?: boolean;
  error?: string | null;
  /** Receives the full identity to store (the server replaces it whole). */
  onSave: (identity: AgentIdentity) => void;
  /** Upload a custom .glb; omitted = no custom-model row. */
  onUploadModel?: (file: File) => void;
  onRemoveModel?: () => void;
  /** An upload or removal is in progress. */
  modelBusy?: boolean;
};

/** What the chat knows about the run, from which the mood is derived. */
export type AvatarMoodInput = {
  isStreaming: boolean;
  phase?: 'thinking' | 'running_tool' | 'cancelled' | 'failed' | undefined;
  /** Text arrived in the last moment. */
  isTalking: boolean;
  /** A short reaction after a run ends. */
  reaction?: 'happy' | 'sad' | undefined;
};

export type LiveAvatarOptions = {
  character: AgentCharacter;
  mood: AvatarMood;
  theme: AvatarTheme;
  /** A custom .glb (blob or absolute URL) shown instead of the character. */
  modelUrl?: string | undefined;
};

/** A mounted live avatar. */
export type LiveAvatarHandle = {
  setMood: (mood: AvatarMood) => void;
  setCharacter: (character: AgentCharacter) => void;
  setTheme: (theme: AvatarTheme) => void;
  setModelUrl: (url: string | undefined) => void;
  dispose: () => void;
};

/**
 * One frame of the character's body language. Each mood produces one; the
 * renderer blends them by weight so mood changes ease instead of snapping.
 * All fields are offsets from the rest pose (0 = rest).
 */
export type AvatarPose = {
  /** Vertical offset of the whole figure. */
  y: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  /** Vertical stretch (+) or squash (−) of the body. */
  squash: number;
  eyeX: number;
  eyeY: number;
  /** Eye openness offset (−1 = closed). */
  eyeOpen: number;
  /** Eye tilt (sad brows), radians. */
  eyeTilt: number;
  /** 0 = smile, 1 = open mouth. */
  mouthOpen: number;
  /** 0 = smile, 1 = frown. */
  frown: number;
  handLeftY: number;
  handRightY: number;
  /** Thought bubbles above the head, 0–1. */
  thought: number;
  /** Busy ring around the body, 0–1. */
  ring: number;
  /** Accessory glow, 0–1. */
  glow: number;
};
