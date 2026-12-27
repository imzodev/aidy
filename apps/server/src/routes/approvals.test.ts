import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import type { ApprovalRequest } from '@aidyagent/shared-types';
import type { ApprovalService } from '../approvals/service.js';
import { AuthMiddleware } from '../websocket/middleware/auth';
import { approvalRoutes } from './approvals';

const auth = new AuthMiddleware({
  enabled: false,
  port: 3001,
  path: '/ws',
  maxConnections: 10,
  heartbeatInterval: 30000,
  auth: { required: true, secret: 'test-secret', tokenExpiry: 60_000 },
  rateLimit: { max: 100, window: 60000 },
});

const held: ApprovalRequest = {
  id: 'r1',
  code: 101,
  status: 'pending',
  payload: {
    kind: 'tool',
    sessionId: 's1',
    agentId: 'support',
    call: { name: 'gmail::send_message', arguments: {} },
    scope: 'call',
    startedBy: {
      driver: 'customer_chat',
      sessionId: 's1',
      agentId: 'support',
    },
    title: 'Use Gmail: send message',
    details: '',
  },
  createdAt: '2026-12-27T10:00:00.000Z',
  expiresAt: null,
  askedAt: null,
  note: null,
};
const step: ApprovalRequest = {
  ...held,
  id: 'step',
  payload: {
    kind: 'workflow_step',
    taskId: 't1',
    taskTitle: 'Quotes',
    subtaskId: 'st1',
    title: 'Approve',
  },
};

describe('approval routes', () => {
  let app: FastifyInstance;
  let headers: Record<string, string>;
  const answer = vi.fn<ApprovalService['answer']>();
  const tokenWith = async (scopes: string[]) => ({
    authorization: `Bearer ${await auth.generateToken({
      clientId: 'test',
      type: 'access',
      scopes,
      expiresIn: 60_000,
    })}`,
  });
  const post = (id: string, payload: Record<string, unknown>, as = headers) =>
    app.inject({
      method: 'POST',
      url: `/approvals/requests/${id}/answer`,
      headers: as,
      payload,
    });

  beforeEach(async () => {
    answer.mockReset().mockResolvedValue({ ok: true, request: held });
    app = Fastify();
    await app.register(approvalRoutes, {
      authMiddleware: auth,
      approvals: {
        listForWeb: async () => [],
        find: async (id: string) =>
          [held, step].find((r) => r.id === id) ?? null,
        answer,
      } as unknown as ApprovalService,
    });
    headers = await tokenWith(['*']);
  });
  afterEach(() => app.close());

  it('need an admin token, since answering runs the call', async () => {
    const limited = await tokenWith(['sessions.list', 'sessions.write']);
    const list = { method: 'GET', url: '/approvals/requests' } as const;
    expect((await app.inject(list)).statusCode).toBe(401);
    expect((await app.inject({ ...list, headers: limited })).statusCode).toBe(
      403,
    );
    expect((await post('r1', { decision: 'yes' }, limited)).statusCode).toBe(
      403,
    );
    expect(answer).not.toHaveBeenCalled();
    expect((await app.inject({ ...list, headers })).json()).toEqual({
      ok: true,
      data: [],
    });
  });

  it('pass the answer and its reason on', async () => {
    const res = await post('r1', { decision: 'no', note: 'too expensive' });
    expect(res.statusCode).toBe(200);
    expect(answer).toHaveBeenCalledWith(held, 'no', {
      answeredBy: 'web',
      note: 'too expensive',
    });
  });

  it('refuse other decisions, unknown requests and workflow steps', async () => {
    expect((await post('r1', { decision: 'maybe' })).statusCode).toBe(400);
    expect((await post('nope', { decision: 'yes' })).statusCode).toBe(404);
    expect((await post('step', { decision: 'yes' })).statusCode).toBe(404);
    expect(answer).not.toHaveBeenCalled();
  });

  it('say so when someone else answered first', async () => {
    answer.mockResolvedValue({
      ok: false,
      code: 'not_waiting',
      error: 'Request 101 was already answered.',
    });
    const res = await post('r1', { decision: 'yes' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toEqual({
      code: 'approval.not_waiting',
      message: 'Request 101 was already answered.',
    });
  });
});
