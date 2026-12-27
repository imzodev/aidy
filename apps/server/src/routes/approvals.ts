import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { APPROVAL_DECISIONS } from '@aidyagent/shared-types';
import type { ApprovalService } from '../approvals/service.js';
import type { AuthMiddleware } from '../websocket/middleware/auth';
import { requireAuth } from '../middleware/require-auth';

export type ApprovalRoutesOptions = {
  authMiddleware: AuthMiddleware;
  approvals: ApprovalService;
};

const answerSchema = z.object({
  decision: z.enum(APPROVAL_DECISIONS),
  note: z.string().max(500).optional(),
  option: z.string().max(200).optional(),
});

/** Held tool calls: what is waiting for the owner, and their answer. */
export const approvalRoutes: FastifyPluginAsync<ApprovalRoutesOptions> = async (
  app,
  options,
) => {
  const { approvals } = options;
  // Requests show a call's full arguments, and answering one runs it.
  const requireAdmin = requireAuth({
    authMiddleware: options.authMiddleware,
    requiredScope: '*',
  });

  /** GET /approvals/requests - calls waiting for an answer, oldest first. */
  app.get('/approvals/requests', { preHandler: requireAdmin }, async () => ({
    ok: true,
    data: await approvals.listForWeb(),
  }));

  /** POST /approvals/requests/:id/answer - { decision, note?, option? } */
  app.post<{ Params: { id: string } }>(
    '/approvals/requests/:id/answer',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const body = answerSchema.safeParse(request.body);
      if (!body.success) {
        return reply.code(400).send({
          ok: false,
          error: {
            code: 'approval.invalid_answer',
            message: `decision must be one of ${APPROVAL_DECISIONS.join(', ')}`,
          },
        });
      }
      const held = await approvals.find(request.params.id);
      if (!held || held.payload.kind !== 'tool') {
        return reply.code(404).send({
          ok: false,
          error: { code: 'approval.not_found', message: 'Request not found' },
        });
      }
      const { decision, note, option } = body.data;
      const result = await approvals.answer(held, decision, {
        answeredBy: 'web',
        ...(note !== undefined && { note }),
        ...(option !== undefined && { option }),
      });
      if (!result.ok) {
        return reply.code(409).send({
          ok: false,
          error: { code: `approval.${result.code}`, message: result.error },
        });
      }
      return { ok: true };
    },
  );
};
