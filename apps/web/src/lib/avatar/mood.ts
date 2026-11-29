import { createSignal, onCleanup } from 'solid-js';
import type { AvatarMood, AvatarMoodInput } from '@aidyagent/shared-types';

/** How long text has to stop for the character to stop "talking". */
export const TALK_HOLD_MS = 700;
export const HAPPY_MS = 1500;
export const SAD_MS = 2200;

/**
 * The character's mood from the run state. A reaction wins only once the run
 * is over; during a run, tools beat text, and text beats thinking.
 */
export function deriveAvatarMood(input: AvatarMoodInput): AvatarMood {
  if (input.isStreaming) {
    if (input.phase === 'failed') return 'sad';
    if (input.phase === 'running_tool') return 'working';
    if (input.isTalking) return 'talking';
    return 'thinking';
  }
  if (input.reaction === 'happy') return 'happy';
  if (input.reaction === 'sad') return 'sad';
  return 'idle';
}

/**
 * The reactive bits deriveAvatarMood needs beyond the chat's own signals:
 * a "talking" flag that holds briefly after each delta, and a short
 * happy/sad reaction after a run. Call the notifiers from the stream
 * handlers.
 */
export function createAvatarMoodTracker() {
  const [isTalking, setIsTalking] = createSignal(false);
  const [reaction, setReaction] = createSignal<'happy' | 'sad' | undefined>(
    undefined,
  );
  let talkTimer: ReturnType<typeof setTimeout> | undefined;
  let reactionTimer: ReturnType<typeof setTimeout> | undefined;

  const react = (value: 'happy' | 'sad', ms: number) => {
    if (reactionTimer) clearTimeout(reactionTimer);
    setReaction(value);
    reactionTimer = setTimeout(() => setReaction(undefined), ms);
  };

  const stopTalking = () => {
    if (talkTimer) clearTimeout(talkTimer);
    talkTimer = undefined;
    setIsTalking(false);
  };

  onCleanup(() => {
    if (talkTimer) clearTimeout(talkTimer);
    if (reactionTimer) clearTimeout(reactionTimer);
  });

  return {
    isTalking,
    reaction,
    onStart: () => {
      if (reactionTimer) clearTimeout(reactionTimer);
      setReaction(undefined);
      stopTalking();
    },
    onDelta: () => {
      setIsTalking(true);
      if (talkTimer) clearTimeout(talkTimer);
      talkTimer = setTimeout(() => setIsTalking(false), TALK_HOLD_MS);
    },
    onEnd: () => {
      stopTalking();
      react('happy', HAPPY_MS);
    },
    onError: () => {
      stopTalking();
      react('sad', SAD_MS);
    },
    onCancel: () => {
      stopTalking();
      if (reactionTimer) clearTimeout(reactionTimer);
      setReaction(undefined);
    },
  };
}
