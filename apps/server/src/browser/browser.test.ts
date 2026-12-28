/**
 * Runs the agents' browsers for real: a fake one wouldn't notice when a new
 * version of Playwright works differently. Skipped where Chromium isn't
 * installed; `aidy browser install` (or CI) installs it.
 */

import { createSocket } from 'node:dgram';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  BrowserLiveInput,
  BrowserLiveMessage,
  BrowserLiveState,
  McpCaller,
} from '@aidyagent/shared-types';
import type { McpToolResult } from '../mcp/client';
import type { createLogger } from '../lib/logger';
import type { AgentBrowser } from './agent-browser';
import { LiveView } from './live-view';
import { BrowserService } from './service';

const PAGES: Record<string, string> = {
  '/login': `<title>Sign in</title>
    <label>Password <input type="password" id="p" style="position:absolute;left:20px;top:20px;width:200px"></label>
    <button style="position:absolute;left:20px;top:80px;width:100px;height:30px"
      onclick="document.cookie='user=irene;max-age=9999';location='/home'">Enter</button>`,
  '/send': `<title>Send</title><form action="/sent">
    <input type="password" name="p" style="position:absolute;left:20px;top:20px;width:200px"></form>`,
  '/home': `<title>Home</title><p id="who"></p>
    <script>who.textContent = document.cookie || 'signed out'</script>`,
  '/links': `<title>Links</title><a href="/home" target="_blank">open home</a>`,
  '/files': `<title>Files</title><a href="/report.csv">report</a>`,
  '/form': `<title>Form</title>
    <select id="s" style="position:absolute;left:10px;top:10px;width:100px;height:20px"
      onchange="out.textContent='picked '+this.value"><option>one<option>two</select>
    <iframe style="position:absolute;left:200px;top:10px;border:5px solid;width:200px;height:100px"
      srcdoc="<select style='position:absolute;left:10px;top:10px;width:100px;height:20px'><option>red<option>blue</select>"></iframe>
    <button style="position:absolute;left:10px;top:200px;width:100px;height:30px"
      onclick="out.textContent=confirm('Sure?')?'agreed':'refused'">ask</button>
    <p id="out" style="position:absolute;top:240px"></p>`,
};

let site: Server;
let base: string;
/** Stands for something in the owner's network. */
let router: Server;
const routerUdp = createSocket('udp4');
let routerPort: number;
let routerCalls: string[] = [];
let home: string;
let service: BrowserService;
const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as ReturnType<typeof createLogger>;

const createService = () =>
  new BrowserService({
    dataDir: join(home, 'browsers'),
    workspacePath: (agentId) => join(home, 'workspaces', agentId),
    listAgents: () => [{ id: 'sales', name: 'Sales' }],
    agentName: (id) => (id === 'sales' ? 'Sales' : id),
    getTimezone: () => 'America/Mexico_City',
    logger,
    // Everything here is on this machine.
    network: {
      kindOf: (_, port) => (port === routerPort ? 'internal' : 'public'),
    },
  });

const routerUrl = (path = '/') => `http://127.0.0.1:${routerPort}${path}`;

/** A page that tries to reach the owner's network from the inside. */
const waysAround = () => `<title>Around</title><p id="out">0</p>
  <iframe src="${routerUrl('/frame')}"></iframe>
  <script>
    let tried = 0;
    const done = () => { out.textContent = 'tried ' + ++tried; };
    const image = new Image();
    image.onload = image.onerror = done;
    image.src = '${routerUrl('/image')}';
    fetch('${routerUrl('/fetch')}', { mode: 'no-cors' }).then(done, done);
    const socket = new WebSocket('${routerUrl('/socket').replace('http', 'ws')}');
    socket.onclose = done;
    const call = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:127.0.0.1:${routerPort}' }],
    });
    call.onicegatheringstatechange = () => {
      if (call.iceGatheringState === 'complete') done();
    };
    call.createDataChannel('x');
    call.createOffer().then((offer) => call.setLocalDescription(offer));
  </script>`;

const chat = (
  sessionId: string,
  more: Partial<McpCaller> = {},
): { caller: McpCaller } => ({
  caller: {
    agentId: 'sales',
    sessionId,
    guest: false,
    privateChat: false,
    ...more,
  },
});

const textOf = (result: McpToolResult): string =>
  result.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n');

const open = async (path: string, options = chat('a')) =>
  textOf(
    await service.callTool('browser_navigate', { url: base + path }, options),
  );

const read = async (options = chat('a')) =>
  textOf(await service.callTool('browser_snapshot', {}, options));

/** A live view with a fake socket, which draws every picture at once. */
async function watch(browserId: string) {
  const ticket = await service.createTicket(browserId);
  const browser = service.useTicket(ticket) as AgentBrowser;
  const states: BrowserLiveState[] = [];
  const pictures: Buffer[] = [];
  let closed: string | undefined;
  const view: LiveView = new LiveView(browser, {
    send: (data) => {
      if (typeof data !== 'string') {
        pictures.push(data);
        void view.receive(JSON.stringify({ type: 'drawn' }));
        return;
      }
      const message = JSON.parse(data) as BrowserLiveMessage;
      if (message.type === 'state') states.push(message);
      else closed = message.reason;
    },
    close: () => {},
  });
  await view.start();
  const send = (input: BrowserLiveInput) => view.receive(JSON.stringify(input));
  return {
    browser,
    view,
    ticket,
    pictures,
    closedBecause: () => closed,
    send,
    click: async (x: number, y: number) => {
      await send({ type: 'pointer', action: 'down', x, y });
      await send({ type: 'pointer', action: 'up', x, y });
    },
    state: (check: (state: BrowserLiveState) => boolean) =>
      vi.waitFor(
        () => {
          const last = states.at(-1);
          if (!last || !check(last)) {
            throw new Error(`Not yet: ${JSON.stringify(last)}`);
          }
          return last;
        },
        { timeout: 5_000 },
      ),
  };
}

describe.skipIf(!existsSync(chromium.executablePath()))('browser', () => {
  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'aidy-browser-test-'));
    site = createServer((request, response) => {
      if (request.url === '/to-router') {
        response.writeHead(302, { location: routerUrl() }).end();
        return;
      }
      if (request.url === '/around') {
        response.setHeader('content-type', 'text/html');
        response.end(waysAround());
        return;
      }
      if (request.url === '/report.csv') {
        response.setHeader('content-disposition', 'attachment');
        response.end('a,b');
        return;
      }
      response.setHeader('content-type', 'text/html');
      response.end(PAGES[request.url ?? ''] ?? '<title>Other</title>');
    });
    await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    router = createServer((request, response) => {
      routerCalls.push(request.url ?? '');
      response.setHeader('content-type', 'text/html');
      response.end('<title>Router</title>router settings');
    });
    router.on('upgrade', (request, socket) => {
      routerCalls.push(request.url ?? '');
      socket.destroy();
    });
    await new Promise<void>((done) => router.listen(0, '127.0.0.1', done));
    routerPort = (router.address() as AddressInfo).port;
    routerUdp.on('message', () => routerCalls.push('/udp'));
    await new Promise<void>((done) =>
      routerUdp.bind(routerPort, '127.0.0.1', done),
    );
    service = createService();
  });

  afterAll(async () => {
    await service.stop();
    site.close();
    router.close();
    routerUdp.close();
    await rm(home, { recursive: true, force: true, maxRetries: 10 });
  });

  it('offers Playwright’s tools, except the one that runs code in Aidy', async () => {
    const names = (await service.listTools()).map((tool) => tool.name);
    expect(names).toContain('browser_navigate');
    expect(names).toContain('browser_ask_person');
    expect(names.filter((name) => name.includes('run_code'))).toEqual([]);
    await expect(
      service.callTool('browser_run_code_unsafe', { code: '1' }, chat('a')),
    ).rejects.toThrow('Unknown tool');
  });

  it('gives the page’s contents, not the name of a file', async () => {
    const before = process.listeners('unhandledRejection').length;
    const page = await open('/links');
    expect(page).toContain('link "open home"');
    expect(page).not.toContain('.yml');
    // Aidy's own errors mustn't be reported to the agent.
    expect(process.listeners('unhandledRejection')).toHaveLength(before);
  });

  it('keeps the tabs of two chats apart, with the same sign-ins', async () => {
    await open('/links', chat('a'));
    await open('/login', chat('b'));
    const page = await read(chat('a'));
    const ref = /link "open home" \[ref=(\w+)\]/.exec(page)?.[1];
    await service.callTool(
      'browser_click',
      { element: 'open home', target: ref },
      chat('a'),
    );
    const list = async (id: string) =>
      textOf(
        await service.callTool('browser_tabs', { action: 'list' }, chat(id)),
      );
    await vi.waitFor(async () => expect(await list('a')).toContain('/home'));
    expect(await list('b')).toContain('/login');
    expect(await list('b')).not.toContain('/links');

    await service.callTool('browser_close', {}, chat('a'));
    expect(await list('b')).toContain('/login');
    const { browsers } = await service.overview();
    expect(browsers).toMatchObject([
      { id: 'sales', agentName: 'Sales', open: true, chats: ['b'] },
    ]);
  });

  it('puts downloads in the workspace', async () => {
    const page = await open('/files');
    const ref = /link "report" \[ref=(\w+)\]/.exec(page)?.[1];
    await service.callTool(
      'browser_click',
      { element: 'report', target: ref },
      chat('a'),
    );
    const folder = join(home, 'workspaces', 'sales', 'browser');
    await vi.waitFor(async () =>
      expect(await readFile(join(folder, 'report.csv'), 'utf-8')).toBe('a,b'),
    );
    expect((await readdir(folder)).filter((f) => f.endsWith('.yml'))).toEqual(
      [],
    );
  });

  it('lets the person sign in, without the agent reading the password', async () => {
    await open('/login');
    const live = await watch('sales');
    await vi.waitFor(() => expect(live.pictures.length).toBeGreaterThan(0));
    // JPEG
    expect(live.pictures[0]?.subarray(0, 2).toString('hex')).toBe('ffd8');
    await live.state((s) => s.url.endsWith('/login') && s.control === 'agent');

    // Watching alone changes nothing.
    await live.click(30, 30);
    await live.send({ type: 'text', text: 'ignored' });
    expect(await read()).not.toContain('ignored');

    await live.send({ type: 'take_over' });
    await live.state((s) => s.control === 'you');
    await live.click(30, 30);
    await live.send({ type: 'text', text: 'hunter2secret' });

    // The agent has to wait meanwhile.
    let answered = false;
    const waiting = read().then((page) => {
      answered = true;
      return page;
    });
    await new Promise((done) => setTimeout(done, 300));
    expect(answered).toBe(false);
    await live.send({ type: 'hand_back' });
    const page = await waiting;
    expect(page).toContain('Password');
    expect(page).toContain('••••••');
    expect(page).not.toContain('hunter2secret');

    await live.send({ type: 'take_over' });
    await live.click(50, 95);
    await live.state((s) => s.url.endsWith('/home'));
    await live.send({ type: 'hand_back' });
    expect(await read()).toContain('user=irene');
    live.view.stop();
  });

  it('hides a password also when the person sent it off themselves', async () => {
    await service.closeBrowser('sales');
    await open('/send');
    const live = await watch('sales');
    await live.send({ type: 'take_over' });
    await live.click(30, 30);
    await live.send({ type: 'text', text: 'open sesame!' });
    await live.send({ type: 'key', key: 'Enter' });
    await live.state((s) => s.url.includes('/sent'));
    await live.send({ type: 'hand_back' });
    const page = await read();
    expect(page).toContain('/sent?p=••••••');
    expect(page).not.toContain('sesame');
    live.view.stop();
  });

  it('gives a chat with a customer a browser without those sign-ins', async () => {
    const customer = chat('customer-1', { guest: true });
    expect(await open('/home', customer)).toContain('signed out');
    expect(await open('/home')).toContain('user=irene');
    const { browsers } = await service.overview();
    expect(browsers.find((b) => b.onlyForChat)).toMatchObject({
      id: 'chat:customer-1',
      onlyForChat: 'customer-1',
      open: true,
    });
    await service.closeBrowser('chat:customer-1');
  });

  it('keeps a customer out of the owner’s network', async () => {
    const customer = chat('customer-2', { guest: true });
    routerCalls = [];
    const direct = textOf(
      await service.callTool(
        'browser_navigate',
        { url: routerUrl() },
        customer,
      ),
    );
    expect(direct).toContain('is blocked');
    const redirected = await open('/to-router', customer);
    expect(redirected).toContain('is blocked');
    expect(redirected).not.toContain('router settings');
    expect(await open('/around', customer)).toContain('Around');
    await vi.waitFor(
      async () => expect(await read(customer)).toContain('tried 4'),
      { timeout: 12_000, interval: 200 },
    );
    expect(routerCalls).toEqual([]);
    await service.closeBrowser('chat:customer-2');

    // The same page for the owner, to be sure it tries.
    expect(await open('/to-router')).toContain('router settings');
    await open('/around');
    await vi.waitFor(
      () =>
        expect(routerCalls).toEqual(
          expect.arrayContaining([
            '/frame',
            '/image',
            '/fetch',
            '/socket',
            '/udp',
          ]),
        ),
      { timeout: 5_000 },
    );
  }, 30_000);

  it('stays signed in after a restart, until the sign-ins are deleted', async () => {
    await service.stop();
    service = createService();
    expect(await open('/home')).toContain('user=irene');
    await service.forget('sales');
    expect(await open('/home')).toContain('signed out');
  });

  it('shows dropdowns and questions, which aren’t in the picture', async () => {
    await open('/form');
    const live = await watch('sales');
    await live.send({ type: 'take_over' });
    await live.click(20, 20);
    const { options } = await live.state((s) => s.options !== undefined);
    expect(options?.map((o) => o.label.trim())).toEqual(['one', 'two']);
    await live.send({ type: 'choose', index: 1 });
    await live.state((s) => s.options === undefined);

    // One in a frame.
    await live.click(200 + 5 + 20, 10 + 5 + 20);
    const inner = await live.state((s) => s.options !== undefined);
    expect(inner.options?.map((o) => o.label.trim())).toEqual(['red', 'blue']);
    await live.send({ type: 'choose', index: null });

    // The page waits for the answer, so this click doesn't end before it.
    const click = live.click(50, 215);
    const { dialog } = await live.state((s) => s.dialog !== undefined);
    expect(dialog).toMatchObject({ kind: 'confirm', message: 'Sure?' });
    await live.send({ type: 'answer_dialog', accept: true });
    await click;
    await live.state((s) => s.dialog === undefined);
    await live.send({ type: 'hand_back' });
    expect(await read()).toContain('agreed');
    live.view.stop();
  });

  it('fits the page to a small screen until it’s handed back', async () => {
    await open('/home');
    const live = await watch('sales');
    await live.send({ type: 'take_over', size: { width: 390, height: 700 } });
    await live.state((s) => s.size.width === 390);
    // Also a tab that opens meanwhile, such as a window to sign in.
    await live.send({ type: 'open', url: `${base}/links` });
    await live.state((s) => s.tabs[0]?.title === 'Links');
    await live.click(20, 15);
    await live.state((s) => s.tabs.length === 2 && s.size.width === 390);
    await live.send({ type: 'hand_back' });
    await live.state((s) => s.size.width === 1280);
    live.view.stop();
  });

  it('only opens web addresses for the person', async () => {
    const live = await watch('sales');
    await live.send({ type: 'take_over' });
    await live.send({ type: 'open', url: 'file:///etc/passwd' });
    await live.state((s) => s.notice?.includes('Only web addresses') ?? false);
    await live.send({ type: 'open', url: `${base}/home` });
    await live.state((s) => s.url.endsWith('/home') && !s.notice);
    await live.send({ type: 'hand_back' });
    live.view.stop();
  });

  it('asks the person, and goes on when they are done', async () => {
    await open('/login');
    const asked = await service.callTool(
      'browser_ask_person',
      { reason: 'Sign in to the shop' },
      chat('a'),
    );
    expect(asked.confirmation?.message).toBe(
      `Sign in to the shop\n${base}/login`,
    );
    const waiting = async () =>
      (await service.overview()).browsers[0]?.waitingFor;
    expect(await waiting()).toBe('Sign in to the shop');

    // They answer without handing the browser back first.
    const live = await watch('sales');
    await live.send({ type: 'take_over' });
    const done = await service.callTool(
      'browser_ask_person',
      { reason: 'Sign in to the shop' },
      {
        ...chat('a'),
        confirmation: { request: 'browser', field: 'done', value: 'done' },
      },
    );
    expect(textOf(done)).toContain('/login (Sign in)');
    expect(await waiting()).toBeUndefined();
    await live.state((s) => s.control === 'agent');
    live.view.stop();

    await service.callTool('browser_ask_person', { reason: 'Pay' }, chat('a'));
    expect(await waiting()).toBe('Pay');
    service.stopWaiting('a');
    expect(await waiting()).toBeUndefined();
  });

  it('can’t wait for an answer in a private chat', async () => {
    const secret = chat('private-1', { privateChat: true });
    const asked = await service.callTool(
      'browser_ask_person',
      { reason: 'Sign in' },
      secret,
    );
    expect(asked.confirmation).toBeUndefined();
    expect(textOf(asked)).toContain('private chat');
    await service.closeBrowser('chat:private-1');
  });

  it('lets a live view connect once, and tells it when the browser closes', async () => {
    const live = await watch('sales');
    expect(service.useTicket(live.ticket)).toBeUndefined();
    await service.closeBrowser('sales');
    expect(live.closedBecause()).toBe('The browser was closed.');
    const { browsers } = await service.overview();
    expect(browsers).toMatchObject([{ id: 'sales', open: false, chats: [] }]);
  });

  it('never deletes a folder outside its own', async () => {
    await expect(service.forget('../workspaces')).rejects.toThrow(
      'Not a valid agent id',
    );
  });
});
