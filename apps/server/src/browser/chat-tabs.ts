import { EventEmitter } from 'node:events';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * The tabs of one chat in a browser that several chats of an agent share.
 *
 * Playwright's tools take every tab of the browser they are given for their
 * own. So each chat gets a view of the browser with only the tabs it opened,
 * and the ones those opened: sign-ins are shared, but two chats that work at
 * the same time don't navigate each other's pages away.
 */
export class ChatTabs {
  /** The browser as this chat's tools see it. */
  readonly context: BrowserContext;
  private readonly open: Page[] = [];
  private readonly events = new EventEmitter();
  private currentPage: Page | undefined;

  constructor(private readonly browser: BrowserContext) {
    browser.on('page', this.onPage);
    this.context = this.createView();
  }

  get pages(): readonly Page[] {
    return this.open;
  }

  /** The tab the chat's tools act on. */
  get current(): Page | undefined {
    return this.currentPage;
  }

  /** Follows which tab a tool call has switched to. */
  followCall(toolName: string, args: Record<string, unknown>): void {
    if (toolName !== 'browser_tabs' || args['action'] !== 'select') return;
    const index = args['index'];
    if (typeof index !== 'number') return;
    this.currentPage = this.open[index] ?? this.currentPage;
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.open].map((page) => page.close()));
  }

  dispose(): void {
    this.browser.off('page', this.onPage);
    this.events.removeAllListeners();
  }

  /** Links and scripts that open a tab open it for the chat they belong to. */
  private readonly onPage = (page: Page): void => {
    void page
      .opener()
      .then((opener) => {
        if (opener && this.open.includes(opener)) this.add(page);
      })
      .catch(() => {
        // Closed again before it could be asked.
      });
  };

  private add(page: Page): void {
    if (this.open.includes(page) || page.isClosed()) return;
    this.open.push(page);
    this.currentPage ??= page;
    page.once('close', () => this.remove(page));
    this.events.emit('page', page);
  }

  private remove(page: Page): void {
    const index = this.open.indexOf(page);
    if (index === -1) return;
    this.open.splice(index, 1);
    if (this.currentPage === page) {
      this.currentPage = this.open[Math.min(index, this.open.length - 1)];
    }
  }

  private createView(): BrowserContext {
    const emitterFor = (event: unknown): EventEmitter =>
      event === 'page'
        ? this.events
        : (this.browser as unknown as EventEmitter);
    const listen =
      (method: 'on' | 'once' | 'off') =>
      (event: string, listener: (...args: unknown[]) => void) => {
        emitterFor(event)[method](event, listener);
        return this.context;
      };
    const own: Record<string, unknown> = {
      pages: () => [...this.open],
      newPage: async () => {
        const page = await this.browser.newPage();
        this.add(page);
        this.currentPage = page;
        return page;
      },
      close: () => this.closeAll(),
      on: listen('on'),
      addListener: listen('on'),
      once: listen('once'),
      off: listen('off'),
      removeListener: listen('off'),
    };
    return new Proxy(this.browser, {
      get: (browser, key) => {
        if (typeof key === 'string' && key in own) return own[key];
        const value: unknown = Reflect.get(browser, key, browser);
        return typeof value === 'function'
          ? (value.bind(browser) as unknown)
          : value;
      },
    });
  }
}
