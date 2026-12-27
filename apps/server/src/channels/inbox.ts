/** Longest a message waits for the one before it to be answered. */
const TURN_WAIT_MAX_MS = 10 * 60_000;
/** Most messages answered in one go. */
const MESSAGES_PER_TURN_MAX = 20;

type Waiting<T> = { ready: Promise<T | null> };
type Chat<T> = { waiting: Waiting<T>[]; last: Promise<void>; users: number };

/**
 * Answers a chat one turn at a time. What arrives during a turn, or while a
 * file is being fetched, is answered together in the next one: three photos
 * sent at once get one reply, not three.
 */
export class ChatInbox<T> {
  private readonly chats = new Map<string, Chat<T>>();

  constructor(private readonly waitMaxMs: number = TURN_WAIT_MAX_MS) {}

  /**
   * Waits for this message's turn and answers it with everything else that is
   * waiting. Resolves null when another message's turn already covered it, or
   * when `ready` gives null (there is nothing to answer). `ready` must not
   * reject.
   */
  async turn<R>(
    key: string,
    ready: Promise<T | null>,
    answer: (messages: T[]) => Promise<R>,
  ): Promise<R | null> {
    const chat = this.chats.get(key) ?? {
      waiting: [],
      last: Promise.resolve(),
      users: 0,
    };
    this.chats.set(key, chat);
    const own: Waiting<T> = { ready };
    chat.waiting.push(own);
    chat.users++;
    const before = chat.last;
    let finish = () => {};
    chat.last = new Promise((resolve) => (finish = resolve));
    try {
      await this.atMost(before);
      if (!chat.waiting.includes(own)) return null;
      if ((await ready) === null) {
        chat.waiting = chat.waiting.filter((message) => message !== own);
        return null;
      }
      const messages: T[] = [];
      while (
        chat.waiting.length > 0 &&
        messages.length < MESSAGES_PER_TURN_MAX
      ) {
        const next = chat.waiting.splice(
          0,
          MESSAGES_PER_TURN_MAX - messages.length,
        );
        for (const message of next) {
          const content = await message.ready;
          if (content !== null) messages.push(content);
        }
      }
      return await answer(messages);
    } finally {
      finish();
      if (--chat.users === 0) this.chats.delete(key);
    }
  }

  /** So one stuck turn doesn't silence the chat for good. */
  private async atMost(turn: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      turn,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, this.waitMaxMs);
        timer.unref();
      }),
    ]);
    clearTimeout(timer);
  }
}
