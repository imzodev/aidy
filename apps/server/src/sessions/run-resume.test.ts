import { describe, expect, it, vi } from 'vitest';
import { RUN_RESUME_NOTE } from '@aidyagent/shared-types';
import { RunEventEmitter } from '../dispatch/events.js';
import { recoverInterruptedRuns } from './run-resume.js';

const NOW = Date.parse('2026-12-11T12:00:00Z');

function storedRun(
  id: string,
  sessionId: string,
  metadata: Record<string, unknown> | null,
  minutesAgo = 1,
) {
  return {
    id,
    sessionId,
    agentId: 'agent-1',
    providerId: 'prov',
    modelId: 'model',
    startedAt: new Date(NOW - minutesAgo * 60_000),
    createdAt: new Date(NOW - minutesAgo * 60_000),
    metadata,
  };
}

function setup(
  runs: ReturnType<typeof storedRun>[],
  reply = 'Done.',
  runMetadata: Record<string, unknown> | null = null,
) {
  const markFailed = vi.fn(async () => null);
  const submitMessageStreaming = vi.fn(
    async (input: {
      onStreamEvent: (e: { type: 'delta'; content: string }) => void;
    }) => {
      input.onStreamEvent({ type: 'delta', content: reply });
      return {
        ok: true as const,
        userMessage: { content: RUN_RESUME_NOTE },
        assistantMessage: { content: reply },
        run: { finishReason: 'stop', promptTokens: 10, metadata: runMetadata },
      };
    },
  );
  const sendToConversation = vi.fn(async () => true);
  const runEvents = new RunEventEmitter();
  const events: string[] = [];
  runEvents.subscribeAll((e) => events.push(e.type));
  const deps = {
    runsRepo: { listRunning: async () => runs, markFailed },
    sessionService: { submitMessageStreaming },
    runEvents,
    sendToConversation,
    now: NOW,
    delayMs: 0,
  } as unknown as Parameters<typeof recoverInterruptedRuns>[0];
  return {
    deps,
    markFailed,
    submitMessageStreaming,
    sendToConversation,
    events,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 10));

describe('recoverInterruptedRuns', () => {
  it('continues a tagged chat run and streams it', async () => {
    const ctx = setup([
      storedRun('r1', 's1', { resume: { kind: 'chat', attended: true } }),
    ]);
    await recoverInterruptedRuns(ctx.deps);
    await flush();

    expect(ctx.markFailed).toHaveBeenCalledWith(
      'r1',
      expect.objectContaining({ errorCode: 'INTERRUPTED' }),
    );
    expect(ctx.submitMessageStreaming).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 's1',
        content: RUN_RESUME_NOTE,
        origin: 'resume',
        attended: true,
        resumeOf: 'r1',
        agentId: 'agent-1',
        providerId: 'prov',
        modelId: 'model',
      }),
    );
    // The continued run must not itself be tagged resumable (one retry only).
    expect(ctx.submitMessageStreaming.mock.calls[0]?.[0]).not.toHaveProperty(
      'resumable',
    );
    expect(ctx.events).toEqual([
      'run.queued',
      'run.started',
      'run.delta',
      'run.completed',
    ]);
    expect(ctx.sendToConversation).not.toHaveBeenCalled();
  });

  it("keeps the chat's manual/auto approval choice", async () => {
    const ctx = setup([
      storedRun('r1', 's1', {
        resume: { kind: 'chat', attended: true, approvalMode: 'ask' },
      }),
    ]);
    await recoverInterruptedRuns(ctx.deps);
    await flush();
    expect(ctx.submitMessageStreaming).toHaveBeenCalledWith(
      expect.objectContaining({ attended: true, approvalMode: 'ask' }),
    );
  });

  it('sends a continued channel run reply to the chat', async () => {
    const ctx = setup(
      [storedRun('r1', 's1', { resume: { kind: 'channel', attended: false } })],
      '<think>hmm</think>All set.',
    );
    await recoverInterruptedRuns(ctx.deps);
    await flush();
    expect(ctx.sendToConversation).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ text: 'All set.', files: [] }),
    );
  });

  it('does not complete or deliver a run that stopped for a choice', async () => {
    const ctx = setup(
      [storedRun('r1', 's1', { resume: { kind: 'channel', attended: false } })],
      'Pick one',
      { suspended: true },
    );
    await recoverInterruptedRuns(ctx.deps);
    await flush();
    expect(ctx.events).not.toContain('run.completed');
    expect(ctx.sendToConversation).not.toHaveBeenCalled();
  });

  it('fails untagged and stale runs as stuck without continuing them', async () => {
    const ctx = setup([
      storedRun('r1', 's1', null),
      storedRun('r2', 's2', { resume: { kind: 'chat', attended: true } }, 120),
    ]);
    await recoverInterruptedRuns(ctx.deps);
    await flush();
    expect(ctx.markFailed).toHaveBeenCalledTimes(2);
    for (const call of ctx.markFailed.mock.calls as unknown as [
      string,
      { errorCode: string },
    ][]) {
      expect(call[1].errorCode).toBe('STUCK');
    }
    expect(ctx.submitMessageStreaming).not.toHaveBeenCalled();
  });

  it('cancels continuations that have not started', async () => {
    const ctx = setup([
      storedRun('r1', 's1', { resume: { kind: 'chat', attended: true } }),
    ]);
    const cancel = await recoverInterruptedRuns({ ...ctx.deps, delayMs: 50 });
    cancel();
    await new Promise((r) => setTimeout(r, 80));
    expect(ctx.submitMessageStreaming).not.toHaveBeenCalled();
  });
});
