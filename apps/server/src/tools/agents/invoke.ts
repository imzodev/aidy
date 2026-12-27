import type { BuiltinTool } from '@aidyagent/runtime';
import type { AgentToolsDeps } from './index.js';
import { agentsInvokeMeta, agentsInvokeAwaitMeta } from '../catalog.js';
import { awaitDispatch, SUB_AGENT_TIMEOUT_MS } from './await-dispatch.js';

export function createAgentsInvokeTool(deps: AgentToolsDeps): BuiltinTool {
  return {
    name: agentsInvokeMeta.name,
    description: agentsInvokeMeta.description,
    parameters: {
      type: 'object',
      properties: {
        agentId: {
          type: 'string',
          description:
            'The agent ID to invoke. Use agents_list to discover available agents. ' +
            'Delegate only work another agent is better placed to do; do not invoke yourself.',
        },
        content: {
          type: 'string',
          description: 'The message/prompt to send to the agent.',
        },
        sessionId: {
          type: 'string',
          description:
            'Optional. If provided, the message is sent to this existing session. ' +
            'If omitted, a new session is created automatically. ' +
            'Use an explicit sessionId for multi-turn conversations with the same agent.',
        },
      },
      required: ['agentId', 'content'],
    },

    async execute(args, ctx) {
      const agentId = args['agentId'];
      const content = args['content'];
      const sessionId =
        typeof args['sessionId'] === 'string' && args['sessionId'].trim()
          ? args['sessionId'].trim()
          : undefined;

      if (typeof agentId !== 'string' || !agentId.trim()) {
        return {
          ok: false,
          error: 'agentId is required and must be a non-empty string',
        };
      }
      if (typeof content !== 'string' || !content.trim()) {
        return {
          ok: false,
          error: 'content is required and must be a non-empty string',
        };
      }

      if (!deps.getSessionService) {
        return {
          ok: false,
          error: 'Session service is not available. Cannot invoke agent.',
        };
      }

      const sessionService = deps.getSessionService();
      const result = await sessionService.dispatchAgent({
        agentId: agentId.trim(),
        content: content.trim(),
        ...(sessionId ? { sessionId } : {}),
        ...(ctx.sessionId ? { parentSessionId: ctx.sessionId } : {}),
        ...(ctx.runId ? { parentRunId: ctx.runId } : {}),
      });

      if (!result.ok) {
        return { ok: false, error: result.error };
      }

      const { sessionId: resolvedId, done } = result;
      void done.catch((_err: unknown) => {
        // Silently ignored — the run will show as failed via sessions_read
      });

      const created = sessionId ? '' : ' Created new session.';
      return {
        ok: true,
        content: [
          `Dispatched to agent "${agentId.trim()}" in session "${resolvedId}".${created}`,
          '',
          'The agent will process this message in the background. To check progress:',
          `  sessions_read(sessionId: "${resolvedId}")`,
        ].join('\n'),
      };
    },
  };
}

export function createAgentsInvokeAndWaitTool(
  deps: AgentToolsDeps,
): BuiltinTool {
  return {
    name: agentsInvokeAwaitMeta.name,
    description: agentsInvokeAwaitMeta.description,
    parameters: {
      type: 'object',
      properties: {
        agentId: {
          type: 'string',
          description:
            'The agent ID to invoke. Use agents_list to discover available agents.',
        },
        content: {
          type: 'string',
          description: 'The message/prompt to send to the agent.',
        },
        sessionId: {
          type: 'string',
          description:
            'Optional. If provided, the message is sent to this existing session. ' +
            'If omitted, a new session is created automatically.',
        },
      },
      required: ['agentId', 'content'],
    },

    async execute(args, ctx) {
      const agentId = args['agentId'];
      const content = args['content'];
      const sessionId =
        typeof args['sessionId'] === 'string' && args['sessionId'].trim()
          ? args['sessionId'].trim()
          : undefined;

      if (typeof agentId !== 'string' || !agentId.trim()) {
        return {
          ok: false,
          error: 'agentId is required and must be a non-empty string',
        };
      }
      if (typeof content !== 'string' || !content.trim()) {
        return {
          ok: false,
          error: 'content is required and must be a non-empty string',
        };
      }

      if (!deps.getSessionService) {
        return {
          ok: false,
          error: 'Session service is not available. Cannot invoke agent.',
        };
      }

      const signal = ctx?.signal;
      const sessionService = deps.getSessionService();

      // Step 1: Dispatch the agent
      const dispatchResult = await sessionService.dispatchAgent({
        agentId: agentId.trim(),
        content: content.trim(),
        ...(sessionId ? { sessionId } : {}),
        ...(ctx?.sessionId ? { parentSessionId: ctx.sessionId } : {}),
        ...(ctx?.runId ? { parentRunId: ctx.runId } : {}),
      });

      if (!dispatchResult.ok) {
        return { ok: false, error: dispatchResult.error };
      }

      const { sessionId: resolvedId, done } = dispatchResult;
      const name = agentId.trim();
      const created = sessionId ? '' : ' Created new session.';
      const timeoutMs = deps.subAgentTimeoutMs ?? SUB_AGENT_TIMEOUT_MS;

      // On Stop or timeout the sub-agent keeps running in its own session (its
      // lifecycle is owned by that session, not this tool call) and stays
      // readable with sessions_read.
      const outcome = await awaitDispatch(done, timeoutMs, signal);
      switch (outcome.status) {
        case 'succeeded':
          return {
            ok: true,
            content: [
              `Agent "${name}" completed successfully in session "${resolvedId}".${created}`,
              '',
              'Response:',
              outcome.content || '(no response content)',
            ].join('\n'),
          };
        case 'waiting':
          return {
            ok: true,
            content: [
              `Agent "${name}" stopped to wait for input in session "${resolvedId}".${created}`,
              '',
              'Last message:',
              outcome.content || '(no response content)',
            ].join('\n'),
          };
        case 'failed':
          return {
            ok: false,
            error: `Agent "${name}" failed: ${outcome.error || 'Unknown error'}`,
          };
        case 'cancelled':
          return {
            ok: false,
            error: 'Cancelled by user while waiting for agent response',
          };
        case 'timeout':
          return {
            ok: false,
            error:
              `Timeout waiting for agent "${name}" after ${Math.round(timeoutMs / 1000)}s. ` +
              `Session "${resolvedId}" is still processing. ` +
              `Check later with: sessions_read(sessionId: "${resolvedId}")`,
          };
      }
    },
  };
}
