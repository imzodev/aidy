import type { FastifyPluginAsync } from 'fastify';
import {
  TOOL_AUDIT_EVENTS,
  type ToolAuditEvent,
  type ToolAuditQuery,
} from '@aidyagent/shared-types';
import type { ToolAuditStore } from '@aidyagent/db';
import type { AuthMiddleware } from '../websocket/middleware/auth';
import { requireAuth } from '../middleware/require-auth';

export type ToolAuditRoutesOptions = {
  authMiddleware: AuthMiddleware;
  store: ToolAuditStore;
};

type ToolAuditQuerystring = {
  limit?: string;
  before?: string;
  sessionId?: string;
  agentId?: string;
  event?: string;
};

export const toolAuditRoutes: FastifyPluginAsync<
  ToolAuditRoutesOptions
> = async (app, options) => {
  // The trail names every command and browser action an agent took, so only
  // an admin token may read it.
  const requireAdmin = requireAuth({
    authMiddleware: options.authMiddleware,
    requiredScope: '*',
  });

  // GET /api/tool-audit - newest first
  app.get<{ Querystring: ToolAuditQuerystring }>(
    '/tool-audit',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const q = request.query;
      if (
        q.event !== undefined &&
        !(TOOL_AUDIT_EVENTS as readonly string[]).includes(q.event)
      ) {
        return reply.code(400).send({ error: `Unknown event "${q.event}"` });
      }
      if (q.before !== undefined && Number.isNaN(Date.parse(q.before))) {
        return reply.code(400).send({ error: '"before" must be a date' });
      }
      const limit = q.limit === undefined ? undefined : Number(q.limit);
      const query: ToolAuditQuery = {
        ...(limit !== undefined && Number.isFinite(limit) && { limit }),
        ...(q.before !== undefined && { before: q.before }),
        ...(q.sessionId !== undefined && { sessionId: q.sessionId }),
        ...(q.agentId !== undefined && { agentId: q.agentId }),
        ...(q.event !== undefined && { event: q.event as ToolAuditEvent }),
      };
      return reply.send({ entries: await options.store.list(query) });
    },
  );
};
