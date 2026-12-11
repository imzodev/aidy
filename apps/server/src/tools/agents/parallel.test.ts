import { describe, expect, it, vi } from 'vitest';
import type { AgentRegistry } from '../../agents/registry.js';
import type { SessionMessageService } from '../../sessions/service.js';
import { createAgentsParallelTool, MAX_PARALLEL_AGENTS } from './parallel.js';

const CTX = { agentId: 'lead', sessionId: 'parent-session' };

function finished(content: string) {
  return Promise.resolve({
    ok: true,
    assistantMessage: { content },
    run: { metadata: null },
  });
}

function makeTool(
  dispatchAgent: ReturnType<typeof vi.fn>,
  subAgentTimeoutMs?: number,
) {
  const svc = { dispatchAgent } as unknown as SessionMessageService;
  return createAgentsParallelTool({
    registry: {} as AgentRegistry,
    getSessionService: () => svc,
    ...(subAgentTimeoutMs !== undefined && { subAgentTimeoutMs }),
  });
}

describe('agents_parallel', () => {
  it('runs every task at the same time and reports results in order', async () => {
    const releases: (() => void)[] = [];
    let session = 0;
    const dispatchAgent = vi.fn(
      async (p: { agentId: string; content: string }) => {
        session++;
        const sessionId = `s${session}`;
        // Each run only finishes when released, so all must be in flight
        // together for the tool to return.
        const done = new Promise((resolve) => {
          releases.push(() =>
            resolve({
              ok: true,
              assistantMessage: { content: `${p.agentId}: ${p.content}` },
              run: { metadata: null },
            }),
          );
        });
        return { ok: true, sessionId, done };
      },
    );
    const tool = makeTool(dispatchAgent);
    const pending = tool.execute(
      {
        tasks: [
          { agentId: 'researcher', content: 'topic A' },
          { agentId: 'writer', content: 'topic B' },
        ],
      },
      CTX,
    );
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    // Release out of order; the report keeps task order.
    releases[1]?.();
    releases[0]?.();
    const result = await pending;

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.content).toContain('2 of 2 agent task(s) finished.');
      const a = result.content.indexOf('researcher: topic A');
      const b = result.content.indexOf('writer: topic B');
      expect(a).toBeGreaterThan(-1);
      expect(b).toBeGreaterThan(a);
    }
    expect(dispatchAgent).toHaveBeenCalledWith(
      expect.objectContaining({ parentSessionId: 'parent-session' }),
    );
  });

  it('reports partial failures without failing the whole call', async () => {
    const dispatchAgent = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        sessionId: 's1',
        done: finished('fine'),
      })
      .mockResolvedValueOnce({ ok: false, error: 'Agent "x" not found.' });
    const result = await makeTool(dispatchAgent).execute(
      {
        tasks: [
          { agentId: 'researcher', content: 'a' },
          { agentId: 'x', content: 'b' },
        ],
      },
      CTX,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.content).toContain('1 of 2');
      expect(result.content).toContain('not started. Agent "x" not found.');
    }
  });

  it('fails when no task finishes', async () => {
    const dispatchAgent = vi.fn().mockResolvedValue({
      ok: true,
      sessionId: 's1',
      done: new Promise(() => {}),
    });
    const result = await makeTool(dispatchAgent, 20).execute(
      { tasks: [{ agentId: 'researcher', content: 'a' }] },
      CTX,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('still running');
  });

  it('rejects too many tasks and malformed ones', async () => {
    const dispatchAgent = vi.fn();
    const tool = makeTool(dispatchAgent);
    const many = Array.from({ length: MAX_PARALLEL_AGENTS + 1 }, () => ({
      agentId: 'a',
      content: 'b',
    }));
    const tooMany = await tool.execute({ tasks: many }, CTX);
    expect(tooMany.ok).toBe(false);

    const empty = await tool.execute({ tasks: [] }, CTX);
    expect(empty.ok).toBe(false);

    const bad = await tool.execute(
      { tasks: [{ agentId: 'a', content: '  ' }] },
      CTX,
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain('tasks[0].content');
    expect(dispatchAgent).not.toHaveBeenCalled();
  });
});
