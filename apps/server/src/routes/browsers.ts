import type { FastifyPluginAsync } from 'fastify';
import {
  BROWSER_LIVE_PATH,
  type BrowserLiveTicket,
} from '@aidyagent/shared-types';
import { LiveView } from '../browser/live-view';
import type { BrowserService } from '../browser/service';
import { requireAuth } from '../middleware/require-auth';
import type { AuthMiddleware } from '../websocket/middleware/auth';

export type BrowserRoutesOptions = {
  authMiddleware: AuthMiddleware;
  browsers: BrowserService;
};

type ById = { Params: { id: string } };

/** The agents' browsers: what is open, and what the person can do with them. */
export const browserRoutes: FastifyPluginAsync<BrowserRoutesOptions> = async (
  app,
  { authMiddleware, browsers },
) => {
  // Whoever sees a browser can use everything it is signed in to.
  app.addHook(
    'preHandler',
    requireAuth({ authMiddleware, requiredScope: '*' }),
  );
  const notFound = { error: 'Browser not found' };

  app.get('/browsers', async () => browsers.overview());

  /** POST /browsers/install - starts the download of Chromium. */
  app.post('/browsers/install', async (_request, reply) => {
    browsers.startInstall();
    return reply.code(202).send(browsers.installStatus());
  });

  /** POST /browsers/:id/live - opens it, and lets one live view connect. */
  app.post<ById>('/browsers/:id/live', async (request, reply) => {
    const { id } = request.params;
    if (!browsers.exists(id)) return reply.code(404).send(notFound);
    try {
      const ticket = await browsers.createTicket(id);
      return { ticket } satisfies BrowserLiveTicket;
    } catch (err) {
      request.log.warn({ err, browserId: id }, 'Could not open a browser');
      return reply.code(503).send({
        error: err instanceof Error ? err.message : "The browser didn't open",
      });
    }
  });

  app.post<ById>('/browsers/:id/close', async (request, reply) => {
    await browsers.closeBrowser(request.params.id);
    return reply.code(204).send();
  });

  /** DELETE /browsers/:id/data - signs it out of everything. */
  app.delete<ById>('/browsers/:id/data', async (request, reply) => {
    const { id } = request.params;
    // Only an agent's own browser keeps anything.
    if (!browsers.exists(id) || id.startsWith('chat:')) {
      return reply.code(404).send(notFound);
    }
    await browsers.forget(id);
    return reply.code(204).send();
  });
};

/** Socket of a live view. The ticket stands for the signed-in person. */
export const browserLiveRoute: FastifyPluginAsync<{
  browsers: BrowserService;
}> = async (app, { browsers }) => {
  app.get<{ Querystring: { ticket?: string } }>(
    BROWSER_LIVE_PATH,
    { websocket: true },
    (socket, request) => {
      const browser = browsers.useTicket(request.query.ticket ?? '');
      if (!browser) {
        socket.close(1008, 'Not allowed');
        return;
      }
      const view = new LiveView(browser, {
        send: (data) => {
          if (socket.readyState === socket.OPEN) socket.send(data);
        },
        close: () => socket.close(1000),
      });
      socket.on('message', (data: Buffer, isBinary: boolean) => {
        if (!isBinary) void view.receive(data.toString('utf-8'));
      });
      socket.on('close', () => view.stop());
      view.start().catch((err: unknown) => {
        app.log.warn({ err, browserId: browser.id }, 'Live view failed');
        socket.close(1011, 'The browser could not be shown');
      });
    },
  );
};
