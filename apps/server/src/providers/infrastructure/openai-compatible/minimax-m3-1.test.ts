import { describe, it, expect } from 'vitest';
import { resolveReasoningSupport } from '@aidyagent/shared-types';
import { reasoningRequestParams } from './reasoning.js';
import { MiniMaxAdapterCodec } from './provider-codec/minimax.js';

describe('MiniMax M3.1 Flash', () => {
  it('has a thinking control with no Off (thinking is always on)', () => {
    const support = resolveReasoningSupport('minimax/MiniMax-M3.1-Flash');
    expect(support?.style).toBe('minimax');
    expect(support?.levels).toEqual(['low', 'medium', 'high', 'max']);
  });

  it('leaves older MiniMax models without a control', () => {
    expect(resolveReasoningSupport('MiniMax-M3')).toBeNull();
    expect(resolveReasoningSupport('MiniMax-M2.7')).toBeNull();
  });

  it('always asks for reasoning in its own field, even on Auto', () => {
    expect(reasoningRequestParams('MiniMax-M3.1-Flash', undefined)).toEqual({
      reasoning_split: true,
    });
  });

  it('sends the chosen effort, and moves Off to the lowest level', () => {
    expect(reasoningRequestParams('MiniMax-M3.1-Flash', 'high')).toEqual({
      reasoning_split: true,
      reasoning_effort: 'high',
    });
    expect(reasoningRequestParams('MiniMax-M3.1-Flash', 'off')).toEqual({
      reasoning_split: true,
      reasoning_effort: 'low',
    });
  });

  it('sends nothing extra to older MiniMax models', () => {
    expect(reasoningRequestParams('MiniMax-M3', 'high')).toEqual({});
  });
});

describe('MiniMaxAdapterCodec reasoning_content', () => {
  const codec = new MiniMaxAdapterCodec();

  it('reads streamed and final reasoning', () => {
    expect(
      codec.extractReasoningDelta({
        choices: [{ delta: { reasoning_content: 'thinking…' } }],
      }),
    ).toBe('thinking…');
    expect(codec.extractReasoningField({ reasoning_content: 'done' })).toBe(
      'done',
    );
  });

  it('replays stored reasoning on the assistant message', () => {
    expect(codec.pickRequestReasoningContent({ reasoningContent: 'r' })).toBe(
      'r',
    );
  });

  it('is a no-op for older models that inline <think> tags', () => {
    expect(
      codec.extractReasoningDelta({ choices: [{ delta: { content: 'x' } }] }),
    ).toBeNull();
    expect(codec.extractReasoningField({ content: 'x' })).toBeNull();
    expect(codec.pickRequestReasoningContent({ content: 'x' })).toBeUndefined();
  });
});
