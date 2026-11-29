import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRoot } from 'solid-js';
import {
  HAPPY_MS,
  SAD_MS,
  TALK_HOLD_MS,
  createAvatarMoodTracker,
  deriveAvatarMood,
} from './mood';

describe('deriveAvatarMood', () => {
  const base = { isStreaming: true, isTalking: false } as const;

  it('thinks while waiting, works on tools, talks while text streams', () => {
    expect(deriveAvatarMood({ ...base, phase: 'thinking' })).toBe('thinking');
    expect(deriveAvatarMood({ ...base, phase: 'running_tool' })).toBe(
      'working',
    );
    expect(
      deriveAvatarMood({ ...base, phase: 'thinking', isTalking: true }),
    ).toBe('talking');
    expect(deriveAvatarMood({ ...base, phase: 'failed' })).toBe('sad');
  });

  it('shows the reaction only once the run is over', () => {
    expect(deriveAvatarMood({ ...base, reaction: 'happy' })).toBe('thinking');
    expect(
      deriveAvatarMood({
        isStreaming: false,
        isTalking: false,
        reaction: 'happy',
      }),
    ).toBe('happy');
    expect(
      deriveAvatarMood({
        isStreaming: false,
        isTalking: false,
        reaction: 'sad',
      }),
    ).toBe('sad');
    expect(deriveAvatarMood({ isStreaming: false, isTalking: false })).toBe(
      'idle',
    );
  });
});

describe('createAvatarMoodTracker', () => {
  afterEach(() => vi.useRealTimers());

  it('holds "talking" briefly after each delta', () => {
    vi.useFakeTimers();
    createRoot((dispose) => {
      const tracker = createAvatarMoodTracker();
      tracker.onDelta();
      expect(tracker.isTalking()).toBe(true);
      vi.advanceTimersByTime(TALK_HOLD_MS - 50);
      tracker.onDelta();
      vi.advanceTimersByTime(TALK_HOLD_MS - 50);
      expect(tracker.isTalking()).toBe(true);
      vi.advanceTimersByTime(100);
      expect(tracker.isTalking()).toBe(false);
      dispose();
    });
  });

  it('reacts happy after a run and sad after an error, then settles', () => {
    vi.useFakeTimers();
    createRoot((dispose) => {
      const tracker = createAvatarMoodTracker();
      tracker.onEnd();
      expect(tracker.reaction()).toBe('happy');
      vi.advanceTimersByTime(HAPPY_MS);
      expect(tracker.reaction()).toBeUndefined();

      tracker.onError();
      expect(tracker.reaction()).toBe('sad');
      tracker.onStart();
      expect(tracker.reaction()).toBeUndefined();
      tracker.onError();
      vi.advanceTimersByTime(SAD_MS);
      expect(tracker.reaction()).toBeUndefined();
      dispose();
    });
  });
});
