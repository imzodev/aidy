import type { SubmitMessageResult } from '../../sessions/types.js';

/** How long a delegating agent waits for a sub-agent before moving on. */
export const SUB_AGENT_TIMEOUT_MS = 10 * 60 * 1000;

type DispatchOutcome =
  | { status: 'succeeded'; content: string }
  | { status: 'waiting'; content: string }
  | { status: 'failed'; error: string }
  | { status: 'timeout' }
  | { status: 'cancelled' };

/**
 * Wait for a dispatched sub-agent run to finish, give up after `timeoutMs`,
 * or stop early when `signal` aborts. Giving up does not stop the sub-agent:
 * it keeps running in its own session and can be read later.
 */
export async function awaitDispatch(
  done: Promise<SubmitMessageResult>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<DispatchOutcome> {
  if (signal?.aborted) return { status: 'cancelled' };

  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const stop = new Promise<DispatchOutcome>((resolve) => {
    timer = setTimeout(() => resolve({ status: 'timeout' }), timeoutMs);
    onAbort = () => resolve({ status: 'cancelled' });
    signal?.addEventListener('abort', onAbort, { once: true });
  });

  const finished = (async (): Promise<DispatchOutcome> => {
    try {
      const result = await done;
      if (!result.ok) {
        return result.error.code === 'cancelled'
          ? { status: 'cancelled' }
          : { status: 'failed', error: result.error.message };
      }
      const content = result.assistantMessage?.content ?? '';
      const metadata = (
        result.run as { metadata?: Record<string, unknown> | null } | undefined
      )?.metadata;
      return metadata?.['suspended'] === true
        ? { status: 'waiting', content }
        : { status: 'succeeded', content };
    } catch (err) {
      return {
        status: 'failed',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  })();

  try {
    return await Promise.race([finished, stop]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}
