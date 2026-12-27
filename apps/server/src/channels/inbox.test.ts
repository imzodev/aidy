import { describe, expect, it, vi } from 'vitest';
import { ChatInbox } from './inbox.js';

const after = <T>(ms: number, value: T) =>
  new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

describe('ChatInbox', () => {
  it('answers what arrives together once, in order', async () => {
    const inbox = new ChatInbox<string>();
    const answer = vi.fn(async (messages: string[]) => messages.join('+'));
    const replies = await Promise.all([
      inbox.turn('ana', after(30, 'photo 1'), answer),
      inbox.turn('ana', after(10, 'photo 2'), answer),
      inbox.turn('ana', Promise.resolve('how much?'), answer),
      inbox.turn('bob', Promise.resolve('hi'), answer),
    ]);
    expect(replies).toEqual(['photo 1+photo 2+how much?', null, null, 'hi']);
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it('keeps what arrives during a turn for the next one', async () => {
    const inbox = new ChatInbox<string>();
    let running = 0;
    const answer = async (messages: string[]) => {
      expect(++running).toBe(1);
      await after(20, null);
      running--;
      return messages.join('+');
    };
    const first = inbox.turn('ana', Promise.resolve('one'), answer);
    await after(5, null);
    const rest = ['two', 'three'].map((m) =>
      inbox.turn('ana', Promise.resolve(m), answer),
    );
    expect(await Promise.all([first, ...rest])).toEqual([
      'one',
      'two+three',
      null,
    ]);
  });

  it('skips messages with nothing to answer', async () => {
    const inbox = new ChatInbox<string>();
    const answer = vi.fn(async (messages: string[]) => messages.join('+'));
    const replies = await Promise.all([
      inbox.turn('ana', Promise.resolve(null), answer),
      inbox.turn('ana', Promise.resolve('hello'), answer),
    ]);
    expect(replies).toEqual([null, 'hello']);
  });

  it('carries on after a turn that fails or never ends', async () => {
    const inbox = new ChatInbox<string>(20);
    const failing = inbox.turn('ana', Promise.resolve('one'), async () => {
      throw new Error('model down');
    });
    await expect(failing).rejects.toThrow('model down');
    void inbox.turn('ana', Promise.resolve('two'), () => new Promise(() => {}));
    await after(1, null);
    expect(
      await inbox.turn('ana', Promise.resolve('three'), async (m) => m),
    ).toEqual(['three']);
  });
});
