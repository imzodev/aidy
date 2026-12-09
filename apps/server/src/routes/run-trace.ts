import type { FastifyPluginAsync } from 'fastify';
import { summarizeRunSpans, type RunTrace } from '@aidyagent/shared-types';
import type { RunSpansStore } from '@aidyagent/db';
import type { AuthMiddleware } from '../websocket/middleware/auth';
import { requireAuth } from '../middleware/require-auth';

export type RunTraceRoutesOptions = {
  authMiddleware: AuthMiddleware;
  store: RunSpansStore;
};

export const runTraceRoutes: FastifyPluginAsync<RunTraceRoutesOptions> = async (
  app,
  options,
) => {
  const auth = requireAuth({ authMiddleware: options.authMiddleware });

  // GET /api/runs/:runId/trace - spans in start order, with totals
  app.get<{ Params: { runId: string } }>(
    '/runs/:runId/trace',
    { preHandler: auth },
    async (request): Promise<RunTrace> => {
      const { runId } = request.params;
      return summarizeRunSpans(runId, await options.store.listByRun(runId));
    },
  );
};
