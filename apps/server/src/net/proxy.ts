import {
  createServer,
  request as sendRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import {
  BlockedAddressError,
  pinnedTo,
  portOf,
  type NetworkGuard,
} from './guard';

/** Headers that are about the connection to the proxy, not about the request. */
const FOR_THE_PROXY = new Set([
  'connection',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
]);

/** Takes them out of a list of names and values, as Node's `rawHeaders` is. */
const forwarded = (rawHeaders: readonly string[]): string[] =>
  rawHeaders.filter((_, index) => {
    const name = rawHeaders[index - (index % 2)] ?? '';
    return !FOR_THE_PROXY.has(name.toLowerCase());
  });

/**
 * A proxy on this machine that only connects where the guard allows it.
 *
 * A browser reaches the network in many ways: links, redirects, scripts,
 * frames, sockets. With this as its only way out, all of them are checked.
 */
export class GuardProxy {
  private readonly sockets = new Set<Duplex>();
  private running: Promise<{ server: Server; url: string }> | undefined;

  constructor(readonly guard: NetworkGuard) {}

  /** The proxy's address. Starts it when it's first needed. */
  async url(): Promise<string> {
    this.running ??= this.start().catch((err: unknown) => {
      this.running = undefined;
      throw err;
    });
    return (await this.running).url;
  }

  async close(): Promise<void> {
    const running = await this.running?.catch(() => undefined);
    this.running = undefined;
    for (const socket of this.sockets) socket.destroy();
    running?.server.close();
  }

  private start(): Promise<{ server: Server; url: string }> {
    // Uploads may take long.
    const server = createServer({ requestTimeout: 0 }, (request, response) => {
      void this.forward(request, response);
    });
    server.on('connect', (request, client, head) => {
      void this.tunnel(request.url ?? '', client, head);
    });
    server.on('connection', (socket) => this.track(socket));
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address() as AddressInfo;
        // It's there for the browser, not a reason to keep Aidy running.
        server.unref();
        resolve({ server, url: `http://127.0.0.1:${port}` });
      });
    });
  }

  private track(socket: Duplex): void {
    this.sockets.add(socket);
    socket.once('close', () => this.sockets.delete(socket));
    // Closing it is all there is to do about it.
    socket.on('error', () => socket.destroy());
  }

  /** Passes on a request without encryption. */
  private async forward(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const target = request.url ?? '';
    const refuse = (status: number, message: string) => {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      response
        .writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })
        .end(message);
    };
    if (!/^http:\/\//i.test(target) || !URL.canParse(target)) {
      refuse(400, 'Not a proxy request');
      return;
    }
    const url = new URL(target);
    const port = portOf(url);
    try {
      const addresses = await this.guard.resolve(url.hostname, port);
      const onward = sendRequest(
        {
          host: url.hostname.replace(/^\[|\]$/g, ''),
          port,
          method: request.method,
          path: `${url.pathname}${url.search}`,
          headers: forwarded(request.rawHeaders),
          lookup: pinnedTo(addresses),
          agent: false,
        },
        (answer) => {
          response.writeHead(
            answer.statusCode ?? 502,
            answer.statusMessage,
            forwarded(answer.rawHeaders),
          );
          answer.once('error', () => response.destroy());
          answer.pipe(response);
        },
      );
      onward.once('error', (err) => refuse(502, err.message));
      response.once('close', () => onward.destroy());
      request.pipe(onward);
    } catch (err) {
      refuse(
        err instanceof BlockedAddressError ? 403 : 502,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  /** Connects an encrypted connection or a WebSocket through. */
  private async tunnel(
    target: string,
    client: Duplex,
    head: Buffer,
  ): Promise<void> {
    const refuse = (status: string) => {
      client.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    };
    if (!URL.canParse(`http://${target}`)) {
      refuse('400 Bad Request');
      return;
    }
    const url = new URL(`http://${target}`);
    const port = portOf(url);
    let onward: Socket;
    try {
      const addresses = await this.guard.resolve(url.hostname, port);
      if (client.destroyed) return;
      onward = connect({
        host: url.hostname.replace(/^\[|\]$/g, ''),
        port,
        lookup: pinnedTo(addresses),
        autoSelectFamily: true,
      });
    } catch (err) {
      refuse(
        err instanceof BlockedAddressError
          ? '403 Forbidden'
          : '502 Bad Gateway',
      );
      return;
    }
    this.track(onward);
    let connected = false;
    onward.once('connect', () => {
      connected = true;
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      onward.write(head);
      client.pipe(onward);
      onward.pipe(client);
    });
    onward.once('close', () => {
      if (connected) client.destroy();
      else refuse('502 Bad Gateway');
    });
    client.once('close', () => onward.destroy());
  }
}
