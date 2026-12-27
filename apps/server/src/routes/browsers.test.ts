import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserService } from '../browser/service';
import { AuthMiddleware } from '../websocket/middleware/auth';
import { browserLiveRoute, browserRoutes } from './browsers';

const auth = new AuthMiddleware({
  enabled: false,
  port: 3001,
  path: '/ws',
  maxConnections: 10,
  heartbeatInterval: 30000,
  auth: { required: true, secret: 'test-secret', tokenExpiry: 60_000 },
  rateLimit: { max: 100, window: 60000 },
});

const service = {
  overview: vi.fn(async () => ({ install: { state: 'ready' }, browsers: [] })),
  installStatus: vi.fn(() => ({ state: 'installing' })),
  startInstall: vi.fn(),
  exists: vi.fn((id: string) => id === 'sales' || id === 'chat:s1'),
  createTicket: vi.fn(async () => 'ticket-1'),
  useTicket: vi.fn(() => undefined),
  closeBrowser: vi.fn(async () => {}),
  forget: vi.fn(async () => {}),
};

describe('browser routes', () => {
  let app: FastifyInstance;
  const request = async (
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    scopes: string[] = ['*'],
  ) =>
    app.inject({
      method,
      url,
      headers: {
        authorization: `Bearer ${await auth.generateToken({
          clientId: 'test',
          type: 'access',
          scopes,
          expiresIn: 60_000,
        })}`,
      },
    });

  beforeEach(async () => {
    vi.clearAllMocks();
    app = Fastify();
    const browsers = service as unknown as BrowserService;
    await app.register(websocket);
    await app.register(browserRoutes, { authMiddleware: auth, browsers });
    await app.register(browserLiveRoute, { browsers });
    await app.ready();
  });
  afterEach(() => app.close());

  it('is only for people with full access', async () => {
    const anonymous = await app.inject({ method: 'GET', url: '/browsers' });
    expect(anonymous.statusCode).toBe(401);
    for (const [method, url] of [
      ['GET', '/browsers'],
      ['POST', '/browsers/install'],
      ['POST', '/browsers/sales/live'],
      ['POST', '/browsers/sales/close'],
      ['DELETE', '/browsers/sales/data'],
    ] as const) {
      const response = await request(method, url, ['sessions.list']);
      expect(response.statusCode, url).toBe(403);
    }
    expect(service.createTicket).not.toHaveBeenCalled();
    expect(service.forget).not.toHaveBeenCalled();
  });

  it('gives a ticket for a live view', async () => {
    const response = await request('POST', '/browsers/sales/live');
    expect(response.json()).toEqual({ ticket: 'ticket-1' });
    const unknown = await request('POST', '/browsers/nobody/live');
    expect(unknown.statusCode).toBe(404);
  });

  it('says why a browser does not open', async () => {
    service.createTicket.mockRejectedValueOnce(new Error('No space left'));
    const response = await request('POST', '/browsers/sales/live');
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: 'No space left' });
  });

  it('only deletes the sign-ins of an agent', async () => {
    const chat = await request('DELETE', '/browsers/chat:s1/data');
    expect(chat.statusCode).toBe(404);
    expect(service.forget).not.toHaveBeenCalled();
    const own = await request('DELETE', '/browsers/sales/data');
    expect(own.statusCode).toBe(204);
    expect(service.forget).toHaveBeenCalledWith('sales');
  });

  it('turns away a live view without a valid ticket', async () => {
    const socket = await app.injectWS('/ws/browser?ticket=made-up');
    const code = await new Promise((resolve) => socket.on('close', resolve));
    expect(code).toBe(1008);
    expect(service.useTicket).toHaveBeenCalledWith('made-up');
  });
});
