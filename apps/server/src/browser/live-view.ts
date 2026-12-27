import type { CDPSession, ElementHandle, Frame, Page } from 'playwright-core';
import { z } from 'zod';
import {
  BROWSER_SIZE,
  type BrowserSize,
  type BrowserLiveInput,
  type BrowserLiveMessage,
  type BrowserLiveState,
  type BrowserOptionDto,
} from '@aidyagent/shared-types';
import type { AgentBrowser } from './agent-browser';

const STATE_DELAY_MS = 80;
const OPEN_TIMEOUT_MS = 30_000;
const OPTIONS_MAX = 500;
const SMALLEST_SIZE = 280;

const position = {
  x: z.number().finite().min(0).max(10_000),
  y: z.number().finite().min(0).max(10_000),
};
const scroll = z.number().finite().min(-5_000).max(5_000);
const tabId = z.string().max(100);

const inputSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('drawn') }),
  z.object({ type: z.literal('show_tab'), id: tabId }),
  z.object({
    type: z.literal('take_over'),
    size: z
      .object({
        width: z.number().int().min(SMALLEST_SIZE).max(BROWSER_SIZE.width),
        height: z.number().int().min(SMALLEST_SIZE).max(1_600),
      })
      .optional(),
  }),
  z.object({ type: z.literal('hand_back') }),
  z.object({
    type: z.literal('pointer'),
    action: z.enum(['move', 'down', 'up']),
    ...position,
  }),
  z.object({ type: z.literal('wheel'), ...position, dx: scroll, dy: scroll }),
  z.object({ type: z.literal('key'), key: z.string().min(1).max(60) }),
  z.object({ type: z.literal('text'), text: z.string().max(20_000) }),
  z.object({ type: z.literal('open'), url: z.string().max(8_000) }),
  z.object({
    type: z.literal('go'),
    to: z.enum(['back', 'forward', 'reload']),
  }),
  z.object({ type: z.literal('close_tab'), id: tabId }),
  z.object({
    type: z.literal('answer_dialog'),
    accept: z.boolean(),
    text: z.string().max(20_000).optional(),
  }),
  z.object({
    type: z.literal('choose'),
    index: z.number().int().min(0).max(OPTIONS_MAX).nullable(),
  }),
]) satisfies z.ZodType<BrowserLiveInput, z.ZodTypeDef, unknown>;

/** The socket of a live view, as far as it is needed here. */
export type LiveSocket = {
  send: (data: string | Buffer) => void;
  close: () => void;
};

/**
 * Shows a browser to one person, and passes on what they do in it.
 *
 * Pictures come from Chromium's own screencast. The next one is only asked for
 * once the last was drawn, so a slow connection gets fewer, not older ones.
 */
export class LiveView {
  private readonly me = Symbol('live view');
  private readonly stopCounting: () => void;
  private readonly cleanUp: (() => void)[] = [];
  private page: Page | undefined;
  private cast: CDPSession | undefined;
  /** The picture that waits to be drawn. */
  private drawing: number | undefined;
  /** A tab the person picked; otherwise the one in use is shown. */
  private pinned: Page | undefined;
  private dropdown: ElementHandle<HTMLSelectElement> | undefined;
  private options: BrowserOptionDto[] | undefined;
  private notice: string | undefined;
  private wasInControl = false;
  private stateTimer: ReturnType<typeof setTimeout> | undefined;
  private inputs: Promise<void> = Promise.resolve();
  /** Size that fits the person's screen, if it's a small one. */
  private size: BrowserSize | undefined;
  private readonly resized = new Set<Page>();
  private unlisten: (() => void) | undefined;
  private stopped = false;

  constructor(
    private readonly browser: AgentBrowser,
    private readonly socket: LiveSocket,
  ) {
    this.stopCounting = browser.addViewer();
  }

  async start(): Promise<void> {
    const { events } = this.browser;
    const onShown = () => {
      if (this.inControl) this.pinned = undefined;
      void this.follow();
    };
    const onPerson = () => this.controlChanged();
    const onDialog = () => this.sendState();
    const onClosed = (reason: string) => {
      this.send({ type: 'closed', reason });
      this.socket.close();
    };
    events.on('shown', onShown);
    events.on('person', onPerson);
    events.on('dialog', onDialog);
    events.once('closed', onClosed);
    this.cleanUp.push(() => {
      events.off('shown', onShown);
      events.off('person', onPerson);
      events.off('dialog', onDialog);
      events.off('closed', onClosed);
    });
    await this.browser.ensurePage();
    await this.follow();
    this.sendState();
  }

  /** The connection is gone. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.stateTimer);
    for (const clean of this.cleanUp) clean();
    this.unlisten?.();
    this.browser.viewerLeft(this.me);
    this.stopCounting();
    void this.cast?.detach().catch(ignore);
  }

  /** Handles a message, in the order they came. */
  receive(data: string): Promise<void> {
    const parsed = inputSchema.safeParse(parseJson(data));
    if (!parsed.success) return Promise.resolve();
    const input = parsed.data;
    // Not in line with the rest: a page that hangs must not stop these.
    if (input.type === 'drawn') {
      this.askForNext();
      return Promise.resolve();
    }
    if (input.type === 'answer_dialog') return this.answerDialog(input);
    this.inputs = this.inputs.then(() =>
      this.handle(input).catch((err: unknown) => {
        this.notice = shortReason(err);
        this.sendState();
      }),
    );
    return this.inputs;
  }

  private get inControl(): boolean {
    return this.browser.isControlledBy(this.me);
  }

  private async handle(input: BrowserLiveInput): Promise<void> {
    if (input.type === 'show_tab') {
      const page = this.browser.findTab(input.id);
      if (this.inControl && page) return this.browser.show(page);
      this.pinned = page;
      return this.follow();
    }
    if (input.type === 'take_over') return this.takeOver(input.size);
    if (!this.inControl) return;
    this.browser.noteInput();
    const { page } = this;
    if (input.type === 'hand_back') return this.browser.release();
    if (!page) return;
    switch (input.type) {
      case 'pointer':
        return this.point(page, input);
      case 'wheel':
        await page.mouse.move(input.x, input.y);
        return page.mouse.wheel(input.dx, input.dy);
      case 'key':
        return this.press(page, input.key);
      case 'text':
        return page.keyboard.insertText(input.text);
      case 'open':
        this.notice = undefined;
        await page.goto(webAddress(input.url), {
          waitUntil: 'commit',
          timeout: OPEN_TIMEOUT_MS,
        });
        return;
      case 'go':
        return this.go(page, input.to);
      case 'close_tab':
        await this.browser.findTab(input.id)?.close();
        await this.browser.ensurePage();
        return;
      case 'choose':
        return this.choose(input.index);
      default:
        return;
    }
  }

  // ---- Control ------------------------------------------------------------

  private async takeOver(size: BrowserSize | undefined): Promise<void> {
    this.notice = undefined;
    this.size = size;
    this.browser.takeOver(this.me);
    if (this.page) await this.fit(this.page);
  }

  /** Makes a page fit the person's screen while they are in control. */
  private async fit(page: Page): Promise<void> {
    if (!this.size || !this.inControl) return;
    this.resized.add(page);
    await this.browser.resize(page, this.size);
    this.sendState();
  }

  private controlChanged(): void {
    if (this.wasInControl && !this.inControl) {
      this.closeDropdown();
      for (const page of this.resized) {
        if (!page.isClosed()) void this.browser.resize(page).catch(ignore);
      }
      this.resized.clear();
      this.size = undefined;
    }
    this.wasInControl = this.inControl;
    this.sendState();
  }

  private async point(
    page: Page,
    input: Extract<BrowserLiveInput, { type: 'pointer' }>,
  ): Promise<void> {
    if (input.action === 'down') {
      this.notice = undefined;
      this.closeDropdown();
      // The click may send the form.
      await this.browser.rememberPasswords();
      // Chromium draws the list of a dropdown outside the page, so it isn't in
      // the picture. The live view shows the entries itself.
      const dropdown = await dropdownAt(page, input.x, input.y);
      if (dropdown) return this.openDropdown(dropdown);
    }
    if (this.dropdown) return;
    await page.mouse.move(input.x, input.y);
    if (input.action === 'down') await page.mouse.down();
    if (input.action === 'up') await page.mouse.up();
  }

  private async press(page: Page, key: string): Promise<void> {
    if (key === 'Enter') await this.browser.rememberPasswords();
    // Playwright only knows the keys of a US keyboard.
    if (/^[^\x20-\x7e]+$/.test(key)) return page.keyboard.insertText(key);
    return page.keyboard.press(key);
  }

  private async go(
    page: Page,
    to: 'back' | 'forward' | 'reload',
  ): Promise<void> {
    const options = { waitUntil: 'commit', timeout: OPEN_TIMEOUT_MS } as const;
    if (to === 'back') await page.goBack(options);
    else if (to === 'forward') await page.goForward(options);
    else await page.reload(options);
  }

  private async answerDialog(
    input: Extract<BrowserLiveInput, { type: 'answer_dialog' }>,
  ): Promise<void> {
    if (!this.inControl || !this.page) return;
    this.browser.noteInput();
    const dialog = this.browser.dialogOf(this.page);
    await (input.accept ? dialog?.accept(input.text) : dialog?.dismiss())
      // The page went away with its question.
      ?.catch(ignore);
    this.sendState();
  }

  // ---- Dropdowns ----------------------------------------------------------

  private async openDropdown(
    dropdown: ElementHandle<HTMLSelectElement>,
  ): Promise<void> {
    this.dropdown = dropdown;
    this.options = await dropdown.evaluate(
      (select, max) =>
        Array.from(select.options)
          .slice(0, max)
          .map((option) => ({
            label: option.label,
            selected: option.selected,
            disabled:
              option.disabled ||
              (option.parentElement instanceof HTMLOptGroupElement &&
                option.parentElement.disabled),
          })),
      OPTIONS_MAX,
    );
    this.sendState();
  }

  private async choose(index: number | null): Promise<void> {
    const { dropdown } = this;
    this.closeDropdown();
    if (dropdown && index !== null) {
      await dropdown.selectOption({ index }, { timeout: 3_000 });
    }
  }

  private closeDropdown(): void {
    if (!this.dropdown) return;
    this.dropdown = undefined;
    this.options = undefined;
    this.sendState();
  }

  // ---- The picture --------------------------------------------------------

  /** Shows the tab that is in use, or the one the person picked. */
  private async follow(): Promise<void> {
    if (this.stopped || this.browser.closed) return;
    if (this.pinned?.isClosed()) this.pinned = undefined;
    const page = this.pinned ?? this.browser.shown;
    if (!page || page === this.page) return this.sendState();
    this.page = page;
    this.dropdown = undefined;
    this.options = undefined;
    this.drawing = undefined;
    this.listen(page);
    const last = this.cast;
    this.cast = undefined;
    await last?.detach().catch(ignore);
    await Promise.all([this.castPage(page), this.fit(page)]).catch(
      (err: unknown) => {
        if (!page.isClosed()) this.notice = shortReason(err);
      },
    );
    this.sendState();
  }

  private listen(page: Page): void {
    this.unlisten?.();
    const onChange = () => this.sendState();
    const onFile = () => {
      if (!this.inControl) return;
      this.notice =
        "Files can't be picked from here. The agent can add one from its workspace.";
      this.sendState();
    };
    page.on('framenavigated', onChange);
    page.on('load', onChange);
    page.on('filechooser', onFile);
    this.unlisten = () => {
      page.off('framenavigated', onChange);
      page.off('load', onChange);
      page.off('filechooser', onFile);
    };
  }

  private async castPage(page: Page): Promise<void> {
    const cast = await page.context().newCDPSession(page);
    if (this.stopped || this.page !== page) {
      await cast.detach().catch(ignore);
      return;
    }
    this.cast = cast;
    cast.on('Page.screencastFrame', ({ data, sessionId }) => {
      if (this.cast !== cast) return;
      this.drawing = sessionId;
      this.socket.send(Buffer.from(data, 'base64'));
    });
    await cast.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 70,
      maxWidth: BROWSER_SIZE.width,
      maxHeight: BROWSER_SIZE.width,
    });
  }

  private askForNext(): void {
    if (this.drawing === undefined) return;
    const sessionId = this.drawing;
    this.drawing = undefined;
    void this.cast
      ?.send('Page.screencastFrameAck', { sessionId })
      .catch(ignore);
  }

  // ---- State --------------------------------------------------------------

  /** Several changes at once make one message. */
  private sendState(): void {
    if (this.stopped) return;
    this.stateTimer ??= setTimeout(() => {
      this.stateTimer = undefined;
      void this.describe().then((state) => this.send(state), ignore);
    }, STATE_DELAY_MS);
  }

  private async describe(): Promise<BrowserLiveState> {
    const { page } = this;
    const dialog = page && this.browser.dialogOf(page);
    return {
      type: 'state',
      tabs: await this.browser.tabs(page),
      url: page?.url() ?? '',
      size: page?.viewportSize() ?? BROWSER_SIZE,
      control: this.inControl
        ? 'you'
        : this.browser.personInControl
          ? 'other'
          : 'agent',
      waitingFor: this.browser.waitingFor,
      dialog: dialog && {
        kind: dialog.type() as 'alert' | 'confirm' | 'prompt' | 'beforeunload',
        message: dialog.message(),
        defaultValue: dialog.defaultValue(),
      },
      options: this.options,
      notice: this.notice,
    };
  }

  private send(message: BrowserLiveMessage): void {
    if (!this.stopped) this.socket.send(JSON.stringify(message));
  }
}

const ignore = (): void => {};

function parseJson(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

/** The part of Playwright's message that says what went wrong. */
const shortReason = (err: unknown): string =>
  (err instanceof Error ? err.message : String(err))
    .split('\n')[0]
    ?.replace(/^[\w.]+: /, '')
    .slice(0, 300) ?? '';

/** What the person typed in the address bar, as a web address. */
export function webAddress(typed: string): string {
  const text = typed.trim();
  // `localhost:3000` has no scheme either, though it looks like one.
  const hasScheme = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text);
  const url = new URL(hasScheme ? text : `https://${text}`);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only web addresses can be opened here');
  }
  return url.href;
}

/** The closed dropdown at a point of the page, also inside frames. */
async function dropdownAt(
  page: Page,
  x: number,
  y: number,
): Promise<ElementHandle<HTMLSelectElement> | undefined> {
  let frame: Frame = page.mainFrame();
  let point = { x, y };
  for (let depth = 0; depth < 5; depth += 1) {
    const handle = await frame.evaluateHandle(({ x, y }): Element | null => {
      let found = document.elementFromPoint(x, y);
      while (found?.shadowRoot) {
        const inside = found.shadowRoot.elementFromPoint(x, y);
        if (!inside || inside === found) break;
        found = inside;
      }
      if (found instanceof HTMLIFrameElement) return found;
      const select = found?.closest('select');
      return select && !select.multiple && select.size <= 1 && !select.disabled
        ? select
        : null;
    }, point);
    const element = handle.asElement();
    if (!element) return undefined;
    const inner = await element.contentFrame();
    if (!inner) return element as ElementHandle<HTMLSelectElement>;
    const corner = await element.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return { x: box.x + el.clientLeft, y: box.y + el.clientTop };
    });
    point = { x: point.x - corner.x, y: point.y - corner.y };
    frame = inner;
  }
  return undefined;
}
