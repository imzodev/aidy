import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { BrowserContext, Dialog, Page } from 'playwright-core';
import {
  BROWSER_SIZE,
  type BrowserSize,
  type BrowserTabDto,
} from '@aidyagent/shared-types';
import type { McpToolResult } from '../mcp/client';
import { ChatTabs } from './chat-tabs';
import { hidePasswords, readPasswords } from './passwords';
import { connectTools, type BrowserTools } from './tools';

/** How long a tool call waits for the person to hand the browser back. */
const WAIT_FOR_PERSON_MS = 10 * 60_000;
/** The person may leave the page for a while, e.g. to read a code they got. */
const PERSON_AWAY_MS = 3 * 60_000;
const PERSON_IDLE_MS = 15 * 60_000;
/** A page an agent waits for the person on isn't closed for this long. */
const KEEP_FOR_PERSON_MS = 2 * 60 * 60_000;

const PERSON_IS_USING_IT =
  "NOT RUN: a person is using this browser right now and hasn't handed it back. Don't try again now: say that you'll continue once they are done.";

export type AgentBrowserOptions = {
  id: string;
  agentId: string;
  /** Set when it's the clean browser of one chat. */
  onlyForChat?: string | undefined;
  context: BrowserContext;
  /** Folder that relative paths and downloads belong to. */
  filesDir: string;
  onChange: () => void;
  now?: (() => number) | undefined;
};

type Chat = { tabs: ChatTabs; tools: BrowserTools };

type Person = {
  /** The live view that is in control. */
  viewer: symbol;
  lastInput: number;
  /** When that view disconnected. */
  leftAt?: number | undefined;
};

/** One open browser, shared by the chats of an agent and by the person. */
export class AgentBrowser {
  readonly id: string;
  readonly agentId: string;
  readonly onlyForChat: string | undefined;
  /** `shown`: another tab is in use. `person`: control changed. */
  readonly events = new EventEmitter<{
    shown: [];
    person: [];
    dialog: [Page];
    closed: [string];
  }>();
  private readonly context: BrowserContext;
  private readonly chats = new Map<string, Promise<Chat>>();
  private readonly tabIds = new WeakMap<Page, string>();
  private readonly dialogs = new Map<Page, Dialog>();
  private readonly passwords = new Set<string>();
  private readonly now: () => number;
  private person: Person | undefined;
  private personWasHere = false;
  /** What chats wait for the person to do. */
  private readonly asked = new Map<string, { reason: string; at: number }>();
  private shownPage: Page | undefined;
  private running = 0;
  private viewers = 0;
  private lastUsed: number;
  private isClosed = false;

  constructor(private readonly options: AgentBrowserOptions) {
    this.id = options.id;
    this.agentId = options.agentId;
    this.onlyForChat = options.onlyForChat;
    this.context = options.context;
    this.now = options.now ?? Date.now;
    this.lastUsed = this.now();
    this.events.setMaxListeners(50);
    for (const page of this.context.pages()) this.watch(page);
    this.context.on('page', (page) => {
      this.watch(page);
      // The person goes on in it, e.g. in a window to sign in with Google.
      if (this.person) this.show(page);
      else this.events.emit('shown');
    });
    this.context.once('close', () => this.gone('The browser was closed.'));
  }

  get closed(): boolean {
    return this.isClosed;
  }

  get personInControl(): boolean {
    return this.person !== undefined;
  }

  /** What an agent waits for the person to do here. */
  get waitingFor(): string | undefined {
    for (const [chatId, { reason, at }] of this.asked) {
      if (this.now() - at <= KEEP_FOR_PERSON_MS) return reason;
      this.asked.delete(chatId);
    }
    return undefined;
  }

  get chatIds(): string[] {
    return [...this.chats.keys()];
  }

  /** The tab that was last in use, by an agent or the person. */
  get shown(): Page | undefined {
    if (this.shownPage && !this.shownPage.isClosed()) return this.shownPage;
    return this.context.pages().at(-1);
  }

  /** Milliseconds since anybody used it; 0 while it's in use. */
  get idleFor(): number {
    const inUse =
      this.running > 0 ||
      this.viewers > 0 ||
      this.person !== undefined ||
      this.waitingFor !== undefined;
    return inUse ? 0 : this.now() - this.lastUsed;
  }

  // ---- The agent ----------------------------------------------------------

  /** Runs one of Playwright's tools in the tabs of a chat. */
  async callTool(
    chatId: string,
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<McpToolResult> {
    if (!(await this.untilFree(signal))) {
      return {
        content: [{ type: 'text', text: PERSON_IS_USING_IT }],
        isError: true,
      };
    }
    this.running += 1;
    this.asked.delete(chatId);
    try {
      const { tabs, tools } = await this.chat(chatId);
      const result = await tools.call(name, args, signal);
      tabs.followCall(name, args);
      if (name === 'browser_close') {
        await this.leave(chatId);
      } else if (tabs.current) {
        this.show(tabs.current);
      }
      return await this.withoutPasswords(result);
    } finally {
      this.running -= 1;
      this.lastUsed = this.now();
    }
  }

  /** The page a chat is on. */
  async pageOf(chatId: string): Promise<Page | undefined> {
    return (await this.chats.get(chatId))?.tabs.current;
  }

  /** Remembers that an agent needs the person here, and on which page. */
  async askPerson(chatId: string, reason: string): Promise<void> {
    this.asked.set(chatId, { reason, at: this.now() });
    const page = await this.pageOf(chatId);
    if (page) this.show(page);
    this.options.onChange();
    this.events.emit('person');
  }

  /** The person said they are done, maybe without handing it back first. */
  personIsDone(chatId: string): void {
    this.asked.delete(chatId);
    this.release();
    this.options.onChange();
  }

  /** The person won't do it. */
  stopWaiting(chatId: string): void {
    if (!this.asked.delete(chatId)) return;
    this.options.onChange();
    this.events.emit('person');
  }

  /** Closes the tabs of a chat. */
  async leave(chatId: string): Promise<void> {
    const chat = await this.chats.get(chatId);
    this.chats.delete(chatId);
    this.asked.delete(chatId);
    if (!chat) return;
    await chat.tools.close();
    await chat.tabs.closeAll().catch(() => {
      // The browser is closing already.
    });
    chat.tabs.dispose();
    this.options.onChange();
  }

  private chat(chatId: string): Promise<Chat> {
    const known = this.chats.get(chatId);
    if (known) return known;
    const tabs = new ChatTabs(this.context);
    const chat = connectTools(tabs.context, this.options.filesDir).then(
      (tools) => ({ tabs, tools }),
    );
    this.chats.set(chatId, chat);
    chat.then(this.options.onChange, () => this.chats.delete(chatId));
    return chat;
  }

  /** What the person typed as a password isn't for the agent to read. */
  private async withoutPasswords(
    result: McpToolResult,
  ): Promise<McpToolResult> {
    if (!this.personWasHere) return result;
    await this.rememberPasswords();
    return hidePasswords(result, this.passwords);
  }

  /** Notes what is in password fields, before a page is left with it. */
  async rememberPasswords(): Promise<void> {
    for (const page of this.context.pages()) {
      for (const password of await readPasswords(page)) {
        this.passwords.add(password);
      }
    }
  }

  // ---- The person ---------------------------------------------------------

  /** Counts a live view, which keeps the browser open. */
  addViewer(): () => void {
    this.viewers += 1;
    let left = false;
    return () => {
      if (left) return;
      left = true;
      this.viewers -= 1;
      this.lastUsed = this.now();
    };
  }

  isControlledBy(viewer: symbol): boolean {
    return this.person?.viewer === viewer;
  }

  /** Agents wait from here on. The last one to take over is in control. */
  takeOver(viewer: symbol): void {
    this.person = { viewer, lastInput: this.now() };
    this.personWasHere = true;
    this.events.emit('person');
    this.options.onChange();
  }

  noteInput(): void {
    if (this.person) this.person.lastInput = this.now();
  }

  /** The view is gone. It may come back, so agents wait a little longer. */
  viewerLeft(viewer: symbol): void {
    if (this.person?.viewer === viewer) this.person.leftAt = this.now();
  }

  /** Gives the browser back to the agents. */
  release(): void {
    if (!this.person) return;
    this.person = undefined;
    this.lastUsed = this.now();
    void this.rememberPasswords();
    this.events.emit('person');
    this.options.onChange();
  }

  /** Hands the browser back when the person seems to have left. */
  checkPerson(): void {
    if (!this.person) return;
    const { lastInput, leftAt } = this.person;
    const now = this.now();
    if (
      now - lastInput > PERSON_IDLE_MS ||
      (leftAt !== undefined && now - leftAt > PERSON_AWAY_MS)
    ) {
      this.release();
    }
  }

  private async untilFree(signal?: AbortSignal): Promise<boolean> {
    const until = this.now() + WAIT_FOR_PERSON_MS;
    while (this.person && !this.isClosed) {
      this.checkPerson();
      const left = until - this.now();
      if (left <= 0) return false;
      signal?.throwIfAborted();
      if (this.person) await this.personChanged(Math.min(left, 5_000), signal);
    }
    signal?.throwIfAborted();
    return true;
  }

  private personChanged(waitMs: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.events.off('person', done);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, waitMs);
      this.events.on('person', done);
      signal?.addEventListener('abort', done, { once: true });
    });
  }

  // ---- Tabs ---------------------------------------------------------------

  show(page: Page): void {
    if (this.shownPage === page) return;
    this.shownPage = page;
    this.events.emit('shown');
  }

  /** The tab with this id. */
  findTab(id: string): Page | undefined {
    return this.context.pages().find((page) => this.tabId(page) === id);
  }

  /** Open tabs. The empty one a browser starts with only counts when alone. */
  async tabs(shown: Page | undefined): Promise<BrowserTabDto[]> {
    const pages = this.context.pages();
    const used = pages.filter(
      (page) => page === shown || page.url() !== 'about:blank',
    );
    return Promise.all(
      used.map(async (page) => ({
        id: this.tabId(page),
        title: await titleOf(page),
        url: page.url(),
        shown: page === shown,
      })),
    );
  }

  dialogOf(page: Page): Dialog | undefined {
    return this.dialogs.get(page);
  }

  async resize(page: Page, size: BrowserSize = BROWSER_SIZE): Promise<void> {
    await page.setViewportSize(size);
  }

  /** A page to show when there is none, e.g. after all tabs were closed. */
  async ensurePage(): Promise<Page> {
    const page = this.shown ?? (await this.context.newPage());
    this.show(page);
    return page;
  }

  async close(): Promise<void> {
    const chats = [...this.chats.values()];
    this.chats.clear();
    await Promise.all(
      chats.map((chat) => chat.then(({ tools }) => tools.close()).catch(noop)),
    );
    await this.context.close().catch(noop);
    this.gone('The browser was closed.');
  }

  private watch(page: Page): void {
    this.tabIds.set(page, randomUUID());
    page.on('dialog', (dialog) => {
      this.dialogs.set(page, dialog);
      this.events.emit('dialog', page);
    });
    page.on('dialogclosed', () => {
      this.dialogs.delete(page);
      this.events.emit('dialog', page);
    });
    page.once('close', () => {
      this.dialogs.delete(page);
      this.events.emit('shown');
    });
  }

  private tabId(page: Page): string {
    return this.tabIds.get(page) ?? '';
  }

  private gone(reason: string): void {
    if (this.isClosed) return;
    this.isClosed = true;
    this.person = undefined;
    this.events.emit('person');
    this.events.emit('closed', reason);
    this.options.onChange();
  }
}

const noop = (): void => {};

/** A page that is busy or shows a dialog doesn't answer. */
export async function titleOf(page: Page): Promise<string> {
  return Promise.race([
    page.title().catch(() => ''),
    new Promise<string>((resolve) => {
      setTimeout(() => resolve(''), 500).unref();
    }),
  ]);
}
