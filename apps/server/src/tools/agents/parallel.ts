import type { BuiltinTool } from '@aidyagent/runtime';
import type { AgentToolsDeps } from './index.js';
import { agentsParallelMeta } from '../catalog.js';
import { awaitDispatch, SUB_AGENT_TIMEOUT_MS } from './await-dispatch.js';

/** Most sub-agents one call may start, to bound cost and provider load. */
export const MAX_PARALLEL_AGENTS = 5;

/**
 * Fan work out to several agents at once and wait for all of them. Each task
 * runs in its own new session, so the agents work independently; the results
 * come back together, in the order the tasks were given.
 */
export function createAgentsParallelTool(deps: AgentToolsDeps): BuiltinTool {
  return {
    name: agentsParallelMeta.name,
    description: agentsParallelMeta.description,
    parameters: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          description:
            `Independent tasks to run at the same time (at most ${MAX_PARALLEL_AGENTS}). ` +
            'Each must make sense on its own: the agents cannot see each other or this conversation.',
          items: {
            type: 'object',
            properties: {
              agentId: {
                type: 'string',
                description:
                  'The agent to run this task. Use agents_list to discover agent IDs. ' +
                  'The same agent may appear in several tasks.',
              },
              content: {
                type: 'string',
                description:
                  'The full instructions for this task, with all the context it needs.',
              },
            },
            required: ['agentId', 'content'],
          },
        },
      },
      required: ['tasks'],
    },

    async execute(args, ctx) {
      const raw = args['tasks'];
      if (!Array.isArray(raw) || raw.length === 0) {
        return { ok: false, error: 'tasks must be a non-empty array' };
      }
      if (raw.length > MAX_PARALLEL_AGENTS) {
        return {
          ok: false,
          error: `At most ${MAX_PARALLEL_AGENTS} tasks can run at once; got ${raw.length}. Split the work into smaller batches.`,
        };
      }
      const tasks: { agentId: string; content: string }[] = [];
      for (const [index, item] of raw.entries()) {
        const agentId = (item as { agentId?: unknown } | null)?.agentId;
        const content = (item as { content?: unknown } | null)?.content;
        if (typeof agentId !== 'string' || !agentId.trim()) {
          return { ok: false, error: `tasks[${index}].agentId is required` };
        }
        if (typeof content !== 'string' || !content.trim()) {
          return { ok: false, error: `tasks[${index}].content is required` };
        }
        tasks.push({ agentId: agentId.trim(), content: content.trim() });
      }

      if (!deps.getSessionService) {
        return {
          ok: false,
          error: 'Session service is not available. Cannot invoke agents.',
        };
      }
      const sessionService = deps.getSessionService();
      const timeoutMs = deps.subAgentTimeoutMs ?? SUB_AGENT_TIMEOUT_MS;

      const results = await Promise.all(
        tasks.map(async (task, index) => {
          const header = `[${index + 1}] Agent "${task.agentId}"`;
          const dispatched = await sessionService.dispatchAgent({
            agentId: task.agentId,
            content: task.content,
            ...(ctx?.sessionId ? { parentSessionId: ctx.sessionId } : {}),
            ...(ctx?.runId ? { parentRunId: ctx.runId } : {}),
          });
          if (!dispatched.ok) {
            return {
              ok: false,
              text: `${header}: not started. ${dispatched.error}`,
            };
          }
          const where = `in session "${dispatched.sessionId}"`;
          const outcome = await awaitDispatch(
            dispatched.done,
            timeoutMs,
            ctx?.signal,
          );
          switch (outcome.status) {
            case 'succeeded':
              return {
                ok: true,
                text: `${header} completed ${where}.\n${outcome.content || '(no response content)'}`,
              };
            case 'waiting':
              return {
                ok: true,
                text: `${header} stopped to wait for input ${where}.\n${outcome.content || '(no response content)'}`,
              };
            case 'failed':
              return {
                ok: false,
                text: `${header} failed ${where}: ${outcome.error || 'Unknown error'}`,
              };
            case 'cancelled':
              return {
                ok: false,
                text: `${header}: stopped waiting (cancelled). It may still be running ${where}.`,
              };
            case 'timeout':
              return {
                ok: false,
                text: `${header}: still running ${where} after ${Math.round(timeoutMs / 1000)}s. Check later with sessions_read.`,
              };
          }
        }),
      );

      const succeeded = results.filter((r) => r.ok).length;
      const report = [
        `${succeeded} of ${results.length} agent task(s) finished.`,
        ...results.map((r) => r.text),
      ].join('\n\n');
      return succeeded === 0
        ? { ok: false, error: report }
        : { ok: true, content: report };
    },
  };
}
