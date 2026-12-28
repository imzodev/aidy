import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import {
  chromium,
  type Browser,
  type BrowserContextOptions,
} from 'playwright-core';
import {
  BROWSER_HANDOVER_TOOL,
  BROWSER_SIZE,
  browserIdFor,
  type BrowserDto,
  type BrowserInstallStatus,
  type BrowserOverview,
  type McpCaller,
  type McpCallOptions,
  type NetworkGuardOptions,
} from '@aidyagent/shared-types';
import type { createLogger } from '../lib/logger';
import type {
  HostedServer,
  McpToolDefinition,
  McpToolResult,
} from '../mcp/client';
import { BlockedAddressError, NetworkGuard } from '../net/guard';
import { GuardProxy } from '../net/proxy';
import { AgentBrowser, titleOf } from './agent-browser';
import { BrowserInstaller, type BrowserLaunch } from './install';
import { listBrowserTools } from './tools';

/** Every open browser takes a few hundred megabytes of memory. */
const OWN_BROWSERS_MAX = 5;
/** Clean ones share one program, so they take less. */
const CLEAN_BROWSERS_MAX = 15;
const CLOSE_AFTER_IDLE_MS = 20 * 60_000;
const CHECK_EVERY_MS = 30_000;
const TICKET_TTL_MS = 30_000;
/** Calls between browsers (WebRTC) would otherwise go around the proxy. */
const NO_DIRECT_CALLS = '--webrtc-ip-handling-policy=disable_non_proxied_udp';

export type BrowserServiceOptions = {
  /** Folder for the sign-ins and other data of the browsers. */
  dataDir: string;
  workspacePath: (agentId: string) => string;
  /** Agents that can use the browser. */
  listAgents: () => { id: string; name: string }[];
  agentName: (agentId: string) => string;
  getTimezone: () => string;
  /** Called when a browser opens, closes or needs the person. */
  onChange?: (() => void) | undefined;
  logger: ReturnType<typeof createLogger>;
  installer?: BrowserInstaller | undefined;
  now?: (() => number) | undefined;
  /** Injectable for tests. */
  network?: Omit<NetworkGuardOptions, 'allowInternal'> | undefined;
};

/** For calls that belong to no chat, such as a test on the MCP page. */
const NOBODY: McpCaller = {
  agentId: '',
  sessionId: 'tool-test',
  guest: true,
  privateChat: true,
};

const text = (message: string, isError = false): McpToolResult => ({
  content: [{ type: 'text', text: message }],
  ...(isError && { isError: true }),
});

/**
 * The browsers of all agents.
 *
 * An agent has one of its own, whose sign-ins are kept. A chat with a customer
 * gets a clean one instead: otherwise a stranger could have the agent open
 * whatever the owner is signed in to. So does a private chat, which must leave
 * nothing behind.
 */
export class BrowserService implements HostedServer {
  private readonly installer: BrowserInstaller;
  private readonly now: () => number;
  private readonly browsers = new Map<string, AgentBrowser>();
  private readonly opening = new Map<string, Promise<AgentBrowser>>();
  private readonly tickets = new Map<string, { id: string; until: number }>();
  /** Page a browser was on when it closed, to show the person that again. */
  private readonly lastUrls = new Map<string, string>();
  private readonly timer: ReturnType<typeof setInterval>;
  /** The way out for the owner's browsers, and for those of customers. */
  private readonly ownerNetwork: GuardProxy;
  private readonly guestNetwork: GuardProxy;
  private cleanProgram: Promise<Browser> | undefined;
  private tools: Promise<McpToolDefinition[]> | undefined;

  constructor(private readonly options: BrowserServiceOptions) {
    this.now = options.now ?? Date.now;
    this.installer =
      options.installer ?? new BrowserInstaller({ onChange: this.changed });
    this.ownerNetwork = new GuardProxy(
      new NetworkGuard({ ...options.network, allowInternal: true }),
    );
    this.guestNetwork = new GuardProxy(
      new NetworkGuard({ ...options.network, allowInternal: false }),
    );
    this.timer = setInterval(() => void this.tidyUp(), CHECK_EVERY_MS);
    this.timer.unref();
  }

  // ---- Tools --------------------------------------------------------------

  listTools(): Promise<McpToolDefinition[]> {
    this.tools ??= listBrowserTools().catch((err: unknown) => {
      this.tools = undefined;
      throw err;
    });
    return this.tools;
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    { caller = NOBODY, confirmation }: McpCallOptions = {},
  ): Promise<McpToolResult> {
    if (name === BROWSER_HANDOVER_TOOL) {
      return confirmation
        ? this.personIsDone(caller)
        : this.askPerson(args, caller);
    }
    // The browser would only say that the connection failed.
    const url = args['url'];
    const { guard } = this.networkFor(caller.guest);
    if (typeof url === 'string' && !(await guard.allows(url))) {
      return text(new BlockedAddressError(url).message, true);
    }
    const browser = await this.openFor(caller);
    return browser.callTool(caller.sessionId, name, args, caller.signal);
  }

  private async askPerson(
    args: Record<string, unknown>,
    caller: McpCaller,
  ): Promise<McpToolResult> {
    const given = args['reason'];
    const reason = typeof given === 'string' ? given.trim() : '';
    if (!reason) return text('Say in "reason" what they have to do.', true);
    const browser = await this.openFor(caller);
    await browser.askPerson(caller.sessionId, reason);
    if (caller.privateChat) {
      return text(
        'In a private chat nothing can wait for an answer. Tell the person what to do: press "Browser" above the chat, then "Take over", hand it back when done, and write to you here.',
      );
    }
    const page = await browser.pageOf(caller.sessionId);
    return {
      ...text('NOT DONE YET: the person has to do this in the browser.', true),
      confirmation: {
        message: page ? `${reason}\n${page.url()}` : reason,
        question: '',
        options: [{ value: 'done', label: "I'm done" }],
        replyTo: { request: 'browser', field: 'done' },
      },
    };
  }

  private async personIsDone(caller: McpCaller): Promise<McpToolResult> {
    const browser = this.browsers.get(browserIdFor(caller));
    browser?.personIsDone(caller.sessionId);
    const page = await browser?.pageOf(caller.sessionId);
    const where = page
      ? `Your tab is on ${page.url()} (${(await titleOf(page)) || 'no title'}).`
      : 'Your tab was closed in the meantime, so open the page again.';
    return text(
      `The person says they are done. ${where} Look at the page with browser_snapshot before you go on.`,
    );
  }

  /** The person refused what an agent asked for from a chat. */
  stopWaiting(chatId: string): void {
    for (const browser of this.browsers.values()) browser.stopWaiting(chatId);
  }

  // ---- For the web app ----------------------------------------------------

  async overview(): Promise<BrowserOverview> {
    const own = this.options.listAgents().map(({ id }) => id);
    const open = [...this.browsers.values()];
    const closed = own.filter((id) => !this.browsers.has(id));
    return {
      install: this.installer.status(),
      browsers: [
        ...(await Promise.all(open.map((browser) => this.describe(browser)))),
        ...closed.map((id) => ({
          id,
          agentId: id,
          agentName: this.options.agentName(id),
          open: false,
          chats: [],
          personInControl: false,
          url: this.lastUrls.get(id),
        })),
      ].sort((a, b) => a.agentName.localeCompare(b.agentName)),
    };
  }

  installStatus(): BrowserInstallStatus {
    return this.installer.status();
  }

  /** Starts the download; its outcome shows in the overview. */
  startInstall(): void {
    void this.installer.prepare().catch((err: unknown) => {
      this.options.logger.warn('Could not get the browser ready', { err });
    });
  }

  /** Whether there is such a browser, open or not. */
  exists(id: string): boolean {
    return (
      this.browsers.has(id) ||
      this.options.listAgents().some((agent) => agent.id === id)
    );
  }

  /** Opens an agent's browser for the person, and lets one view connect. */
  async createTicket(id: string): Promise<string> {
    const browser = this.browsers.get(id) ?? (await this.openOwn(id));
    const page = await browser.ensurePage();
    const lastUrl = this.lastUrls.get(id);
    if (lastUrl && page.url() === 'about:blank') {
      void page.goto(lastUrl).catch(() => {
        // The person sees the page that failed.
      });
    }
    const ticket = randomBytes(32).toString('base64url');
    this.tickets.set(ticket, { id, until: this.now() + TICKET_TTL_MS });
    return ticket;
  }

  useTicket(ticket: string): AgentBrowser | undefined {
    const found = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    if (!found || found.until < this.now()) return undefined;
    return this.browsers.get(found.id);
  }

  async closeBrowser(id: string): Promise<void> {
    const browser = this.browsers.get(id) ?? (await this.opening.get(id));
    if (!browser) return;
    this.lastUrls.delete(id);
    await browser.close();
  }

  /** Signs an agent's browser out of everything. */
  async forget(agentId: string): Promise<void> {
    await this.closeBrowser(agentId);
    const profile = this.profileDir(agentId);
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
    this.changed();
  }

  async close(): Promise<void> {
    const open = [...this.browsers.values()];
    await Promise.all(open.map((browser) => browser.close()));
    await (await this.cleanProgram?.catch(() => undefined))?.close();
    this.cleanProgram = undefined;
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    await this.close();
    await Promise.all([this.ownerNetwork.close(), this.guestNetwork.close()]);
  }

  // ---- Opening and closing ------------------------------------------------

  private openFor(caller: McpCaller): Promise<AgentBrowser> {
    const id = browserIdFor(caller);
    const open = this.browsers.get(id);
    if (open && !open.closed) return Promise.resolve(open);
    return id === caller.agentId ? this.openOwn(id) : this.openClean(caller);
  }

  private openOwn(agentId: string): Promise<AgentBrowser> {
    return this.once(agentId, async () => {
      const launch = await this.launch();
      await this.makeRoom(OWN_BROWSERS_MAX, (b) => !b.onlyForChat);
      const profile = this.profileDir(agentId);
      await mkdir(profile, { recursive: true, mode: 0o700 });
      const context = await chromium.launchPersistentContext(profile, {
        ...launch.options,
        ...(await this.contextOptions(launch, this.ownerNetwork)),
      });
      return new AgentBrowser({
        id: agentId,
        agentId,
        context,
        filesDir: this.options.workspacePath(agentId),
        onChange: this.changed,
        now: this.now,
      });
    });
  }

  private openClean(caller: McpCaller): Promise<AgentBrowser> {
    const id = browserIdFor(caller);
    return this.once(id, async () => {
      const launch = await this.launch();
      await this.makeRoom(CLEAN_BROWSERS_MAX, (b) => !!b.onlyForChat);
      const program = await this.startCleanProgram(launch);
      const context = await program.newContext(
        await this.contextOptions(launch, this.networkFor(caller.guest)),
      );
      const temporaryDir = caller.privateChat
        ? await mkdtemp(join(tmpdir(), 'aidy-browser-'))
        : undefined;
      if (temporaryDir) {
        context.once('close', () => {
          void rm(temporaryDir, { recursive: true, force: true });
        });
      }
      return new AgentBrowser({
        id,
        agentId: caller.agentId,
        onlyForChat: caller.sessionId,
        context,
        filesDir: temporaryDir ?? this.options.workspacePath(caller.agentId),
        onChange: this.changed,
        now: this.now,
      });
    });
  }

  /** One browser per id, also when it's asked for twice at the same time. */
  private once(
    id: string,
    open: () => Promise<AgentBrowser>,
  ): Promise<AgentBrowser> {
    const pending = this.opening.get(id);
    if (pending) return pending;
    const opening = open()
      .then((browser) => {
        this.browsers.set(id, browser);
        browser.events.once('closed', () => {
          if (this.browsers.get(id) === browser) this.browsers.delete(id);
          this.changed();
        });
        return browser;
      })
      .finally(() => {
        this.opening.delete(id);
        this.changed();
      });
    this.opening.set(id, opening);
    return opening;
  }

  private async launch(): Promise<BrowserLaunch> {
    const known = this.installer.status().state === 'ready';
    if (!known) this.options.logger.info('Getting the browser ready');
    const launch = await this.installer.prepare();
    if (!known && launch.options.chromiumSandbox === false) {
      this.options.logger.warn(
        "The browser runs without Chromium's own sandbox, which this machine doesn't allow",
      );
    }
    return launch;
  }

  private startCleanProgram(launch: BrowserLaunch): Promise<Browser> {
    this.cleanProgram ??= chromium
      .launch({ ...launch.options, args: [NO_DIRECT_CALLS] })
      .then((program) => {
        program.once('disconnected', () => {
          this.cleanProgram = undefined;
        });
        return program;
      })
      .catch((err: unknown) => {
        this.cleanProgram = undefined;
        throw err;
      });
    return this.cleanProgram;
  }

  private networkFor(guest: boolean): GuardProxy {
    return guest ? this.guestNetwork : this.ownerNetwork;
  }

  private async contextOptions(
    launch: BrowserLaunch,
    network: GuardProxy,
  ): Promise<BrowserContextOptions> {
    return {
      proxy: { server: await network.url() },
      viewport: BROWSER_SIZE,
      userAgent: launch.userAgent,
      // The server's own is often UTC.
      timezoneId: this.options.getTimezone(),
    };
  }

  /** Closes the browser that was unused the longest when there are too many. */
  private async makeRoom(
    max: number,
    counts: (browser: AgentBrowser) => boolean,
  ): Promise<void> {
    const open = [...this.browsers.values()].filter(counts);
    if (open.length < max) return;
    const [longestIdle] = open
      .filter((browser) => browser.idleFor > 0)
      .sort((a, b) => b.idleFor - a.idleFor);
    if (!longestIdle) {
      throw new Error(
        `${max} browsers are in use already. Try again when one is free.`,
      );
    }
    await this.closeIdle(longestIdle);
  }

  private async tidyUp(): Promise<void> {
    for (const [ticket, { until }] of this.tickets) {
      if (until < this.now()) this.tickets.delete(ticket);
    }
    for (const browser of [...this.browsers.values()]) {
      browser.checkPerson();
      if (browser.idleFor > CLOSE_AFTER_IDLE_MS) await this.closeIdle(browser);
    }
    const cleanInUse = [...this.browsers.values()].some((b) => b.onlyForChat);
    if (!cleanInUse && this.opening.size === 0) {
      await (await this.cleanProgram?.catch(() => undefined))?.close();
    }
  }

  private async closeIdle(browser: AgentBrowser): Promise<void> {
    const url = browser.shown?.url();
    if (!browser.onlyForChat && url?.startsWith('http')) {
      this.lastUrls.set(browser.id, url);
    }
    await browser.close();
  }

  private profileDir(agentId: string): string {
    const base = resolve(this.options.dataDir);
    const dir = resolve(base, agentId);
    // The id ends up in a path that gets deleted.
    if (relative(base, dir) !== agentId || agentId.startsWith('.')) {
      throw new Error(`Not a valid agent id: ${agentId}`);
    }
    return dir;
  }

  private async describe(browser: AgentBrowser): Promise<BrowserDto> {
    const page = browser.shown;
    const url = page?.url();
    return {
      id: browser.id,
      agentId: browser.agentId,
      agentName: this.options.agentName(browser.agentId),
      onlyForChat: browser.onlyForChat,
      open: true,
      chats: browser.chatIds,
      title: page && (await titleOf(page)),
      url: url === 'about:blank' ? undefined : url,
      personInControl: browser.personInControl,
      waitingFor: browser.waitingFor,
    };
  }

  private readonly changed = (): void => {
    this.options.onChange?.();
  };
}
