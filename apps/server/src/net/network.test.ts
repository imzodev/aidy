/** The guard, and the two ways to connect through it, against real servers. */

import { createServer, request, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AddressKind, NetworkAddress } from '@aidyagent/shared-types';
import { createGuardedFetch } from './fetch';
import { BlockedAddressError, NetworkGuard } from './guard';
import { GuardProxy } from './proxy';

// Both servers are on this machine, so their ports tell which is internal.
const PUBLIC = '127.0.0.1';
const INTERNAL = '127.0.0.2';

const NAMES: Record<string, NetworkAddress[]> = {
  'shop.example': [{ address: PUBLIC, family: 4 }],
  'sneaky.example': [{ address: PUBLIC, family: 4 }],
  'inside.example': [{ address: INTERNAL, family: 4 }],
  'both.example': [
    { address: INTERNAL, family: 4 },
    { address: PUBLIC, family: 4 },
  ],
};

const lookup = vi.fn(async (name: string): Promise<NetworkAddress[]> => {
  const found = NAMES[name];
  if (!found) throw new Error(`getaddrinfo ENOTFOUND ${name}`);
  return found;
});

const kindOf = (address: string, to: number): AddressKind =>
  address === INTERNAL || to === secretPort ? 'internal' : 'public';

const createGuard = (allowInternal = false) =>
  new NetworkGuard({ allowInternal, lookup, kindOf });

let shop: Server;
let secret: Server;
let port: number;
let secretPort: number;

const listen = async (server: Server): Promise<number> => {
  await new Promise<void>((done) => server.listen(0, PUBLIC, done));
  return (server.address() as AddressInfo).port;
};

beforeAll(async () => {
  secret = createServer((_, response) => response.end('internal secret'));
  secretPort = await listen(secret);
  shop = createServer((incoming, response) => {
    if (incoming.url === '/to-secret') {
      response
        .writeHead(302, { location: `http://sneaky.example:${secretPort}/` })
        .end();
      return;
    }
    const parts: Buffer[] = [];
    incoming.on('data', (part: Buffer) => parts.push(part));
    incoming.on('end', () => {
      response.setHeader('set-cookie', ['a=1', 'b=2']);
      response.write(`${incoming.method} ${incoming.url} `);
      response.end(
        JSON.stringify({
          host: incoming.headers.host,
          proxy: incoming.headers['proxy-connection'],
          body: Buffer.concat(parts).toString(),
        }),
      );
    });
  });
  port = await listen(shop);
});

afterAll(() => {
  shop.close();
  secret.close();
});

describe('NetworkGuard', () => {
  it('looks at the addresses of a name, not at the name', async () => {
    const guard = createGuard();
    await expect(guard.resolve('inside.example', 80)).rejects.toThrow(
      BlockedAddressError,
    );
    await expect(guard.resolve('both.example', 80)).resolves.toEqual([
      { address: PUBLIC, family: 4 },
    ]);
  });

  it('lets the owner in, but not to the credentials of the machine', async () => {
    const guard = new NetworkGuard({ allowInternal: true });
    expect(await guard.allows('http://192.168.1.1/')).toBe(true);
    expect(await guard.allows('http://localhost:3000/')).toBe(true);
    expect(await guard.allows('http://169.254.169.254/latest/')).toBe(false);
  });

  it.each([
    'http://127.0.0.1/',
    'http://127.1/',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://localhost/',
    'http://LOCALHOST./',
    'http://aidy.localhost/',
    'ws://127.0.0.1/',
    'http://user@127.0.0.1/',
  ])('refuses %s', async (address) => {
    const guard = new NetworkGuard({ allowInternal: false });
    expect(await guard.allows(address)).toBe(false);
  });

  it('leaves names that don’t exist to whoever connects', async () => {
    expect(await createGuard().allows('http://nowhere.example/')).toBe(true);
    expect(await createGuard().allows('about:blank')).toBe(true);
  });

  it('asks for a name once, unless that failed', async () => {
    const guard = createGuard();
    lookup.mockClear();
    await Promise.all([
      guard.resolve('shop.example', 80),
      guard.resolve('shop.example', 443),
    ]);
    expect(lookup).toHaveBeenCalledTimes(1);
    await guard.resolve('nowhere.example', 80).catch(() => {});
    await guard.resolve('nowhere.example', 80).catch(() => {});
    expect(lookup).toHaveBeenCalledTimes(3);
  });
});

describe('createGuardedFetch', () => {
  it('connects to the address that was checked', async () => {
    const response = await createGuardedFetch(createGuard())(
      `http://shop.example:${port}/hello`,
    );
    expect(await response.text()).toContain('GET /hello');
  });

  it('doesn’t follow a redirect to an internal address', async () => {
    await expect(
      createGuardedFetch(createGuard())(
        `http://shop.example:${port}/to-secret`,
      ),
    ).rejects.toMatchObject({ cause: expect.any(BlockedAddressError) });
  });
});

describe('GuardProxy', () => {
  const proxy = new GuardProxy(createGuard());
  afterAll(() => proxy.close());

  /** What a browser sends to its proxy for a page without encryption. */
  const viaProxy = async (
    target: string,
    { method = 'GET', body = '' } = {},
  ): Promise<{ status: number; cookies: string[]; text: string }> => {
    const { port: proxyPort } = new URL(await proxy.url());
    return new Promise((resolve, reject) => {
      const outgoing = request(
        {
          host: '127.0.0.1',
          port: proxyPort,
          method,
          path: target,
          headers: {
            host: URL.canParse(target) ? new URL(target).host : 'x',
            'proxy-connection': 'keep-alive',
          },
        },
        (response) => {
          let text = '';
          response.on('data', (part: Buffer) => (text += part.toString()));
          response.on('end', () =>
            resolve({
              status: response.statusCode ?? 0,
              cookies: response.headers['set-cookie'] ?? [],
              text,
            }),
          );
        },
      );
      outgoing.once('error', reject);
      outgoing.end(body);
    });
  };

  /** What a browser sends for everything else. Gives all that comes back. */
  const viaTunnel = async (target: string, send = ''): Promise<string> => {
    const { port: proxyPort } = new URL(await proxy.url());
    return new Promise((resolve, reject) => {
      let received = '';
      const socket = connect(Number(proxyPort), '127.0.0.1', () =>
        socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`),
      );
      socket.on('data', (part) => {
        if (!received && send) socket.write(send);
        received += part.toString();
      });
      socket.once('error', reject);
      socket.once('close', () => resolve(received));
    });
  };

  it('passes on requests and answers', async () => {
    const { status, cookies, text } = await viaProxy(
      `http://shop.example:${port}/buy?n=1`,
      { method: 'POST', body: 'two shirts' },
    );
    expect(status).toBe(200);
    expect(cookies).toEqual(['a=1', 'b=2']);
    expect(text).toBe(
      `POST /buy?n=1 ${JSON.stringify({ host: `shop.example:${port}`, body: 'two shirts' })}`,
    );
  });

  it('refuses internal addresses and says why', async () => {
    const { status, text } = await viaProxy(
      `http://sneaky.example:${secretPort}/`,
    );
    expect(status).toBe(403);
    expect(text).toContain('Access to "sneaky.example" is blocked');
  });

  it('answers when a site can’t be reached', async () => {
    const { status } = await viaProxy('http://nowhere.example/');
    expect(status).toBe(502);
    expect((await viaProxy('/etc/passwd')).status).toBe(400);
  });

  it('connects encrypted connections and sockets through', async () => {
    const received = await viaTunnel(
      `shop.example:${port}`,
      'GET /inside HTTP/1.1\r\nHost: shop.example\r\nConnection: close\r\n\r\n',
    );
    expect(received).toMatch(/^HTTP\/1\.1 200 Connection Established/);
    expect(received).toContain('GET /inside');
  });

  it('refuses them to internal addresses', async () => {
    expect(await viaTunnel(`sneaky.example:${secretPort}`)).toMatch(
      /^HTTP\/1\.1 403/,
    );
    expect(await viaTunnel(`${INTERNAL}:443`)).toMatch(/^HTTP\/1\.1 403/);
    expect(await viaTunnel('nowhere.example:443')).toMatch(/^HTTP\/1\.1 502/);
  });

  it('starts again after it was closed', async () => {
    const before = await proxy.url();
    await proxy.close();
    await expect(fetch(before)).rejects.toThrow();
    const { status } = await viaProxy(`http://shop.example:${port}/`);
    expect(status).toBe(200);
  });
});
