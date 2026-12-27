/**
 * The browser agents use. It runs inside Aidy: every agent has its own, which
 * stays signed in, and the person can watch it and take over.
 */

import type { McpCaller, McpServerTransportConfig } from './mcp.js';

/** WebSocket event: a browser opened or closed, or needs the person. */
export const BROWSERS_UPDATED_EVENT = 'browsers.updated';

/** Path of the socket a live view connects to. */
export const BROWSER_LIVE_PATH = '/ws/browser';

/** Tool an agent asks the person with to do a step in the browser. */
export const BROWSER_HANDOVER_TOOL = 'browser_ask_person';

/** Size of a page while an agent works in it. */
export const BROWSER_SIZE = { width: 1280, height: 800 } as const;

const PLAYWRIGHT_MCP = /^@playwright\/mcp(@latest)?$/;

/**
 * Whether this is the Playwright server the way its makers document it, which
 * is also how Aidy preinstalls it. Aidy runs that one itself. With any other
 * option or variable, its program is started as written.
 */
export function isAidyBrowser(
  server: Pick<
    McpServerTransportConfig,
    'transport' | 'command' | 'args' | 'env'
  >,
): boolean {
  const packages = (server.args ?? []).filter((arg) => arg !== '-y');
  return (
    server.transport === 'stdio' &&
    server.command === 'npx' &&
    packages.length === 1 &&
    PLAYWRIGHT_MCP.test(packages[0] ?? '') &&
    Object.keys(server.env ?? {}).length === 0
  );
}

/** Whether a call (`server::tool`) asks the person to use the browser. */
export const isBrowserHandover = (toolName: string): boolean =>
  toolName.endsWith(`::${BROWSER_HANDOVER_TOOL}`);

/**
 * Which browser a call uses. An agent's own goes by the agent's id. Chats that
 * mustn't use the owner's sign-ins, or leave a trace, get a clean one.
 */
export const browserIdFor = (
  caller: Pick<McpCaller, 'agentId' | 'sessionId' | 'guest' | 'privateChat'>,
): string =>
  caller.guest || caller.privateChat
    ? `chat:${caller.sessionId}`
    : caller.agentId;

export type BrowserSize = { width: number; height: number };

/** How far getting the browser program is. */
export type BrowserInstallStatus = {
  state: 'ready' | 'missing' | 'installing' | 'failed';
  error?: string | undefined;
};

/** A browser as the web app lists it. */
export type BrowserDto = {
  id: string;
  agentId: string;
  agentName: string;
  /**
   * Set for the clean browser of a single chat, with a customer or private.
   * Without it, this is the agent's own browser.
   */
  onlyForChat?: string | undefined;
  open: boolean;
  /** Chats that have tabs open in it. */
  chats: string[];
  /** Page that was last in use. */
  title?: string | undefined;
  url?: string | undefined;
  personInControl: boolean;
  /** What an agent waits for the person to do in it. */
  waitingFor?: string | undefined;
};

/** Answer of GET /browsers. */
export type BrowserOverview = {
  install: BrowserInstallStatus;
  browsers: BrowserDto[];
};

export type BrowserTabDto = {
  id: string;
  title: string;
  url: string;
  shown: boolean;
};

/** A question of the page itself (alert, confirm, prompt). */
export type BrowserDialogDto = {
  kind: 'alert' | 'confirm' | 'prompt' | 'beforeunload';
  message: string;
  defaultValue: string;
};

/** An entry of a page's dropdown, which the live picture can't show. */
export type BrowserOptionDto = {
  label: string;
  selected: boolean;
  disabled: boolean;
};

/** What a live view shows besides the picture. */
export type BrowserLiveState = {
  type: 'state';
  tabs: BrowserTabDto[];
  url: string;
  size: BrowserSize;
  /** `other`: the person controls it from another window. */
  control: 'agent' | 'you' | 'other';
  waitingFor?: string | undefined;
  dialog?: BrowserDialogDto | undefined;
  /** Entries of the dropdown that was clicked. */
  options?: BrowserOptionDto[] | undefined;
  /** Something that went wrong, e.g. a page that doesn't open. */
  notice?: string | undefined;
};

/** Sent to a live view as text; pictures (JPEG) are sent as binary. */
export type BrowserLiveMessage =
  | BrowserLiveState
  | { type: 'closed'; reason: string };

/** What a live view sends. All but the first two need the person in control. */
export type BrowserLiveInput =
  /** The last picture was drawn, so the next one may come. */
  | { type: 'drawn' }
  | { type: 'show_tab'; id: string }
  /** `size` makes the page fit a small screen until it is handed back. */
  | { type: 'take_over'; size?: BrowserSize | undefined }
  | { type: 'hand_back' }
  | { type: 'pointer'; action: 'move' | 'down' | 'up'; x: number; y: number }
  | { type: 'wheel'; x: number; y: number; dx: number; dy: number }
  /** A key or shortcut, e.g. `Enter` or `ControlOrMeta+a`. */
  | { type: 'key'; key: string }
  | { type: 'text'; text: string }
  | { type: 'open'; url: string }
  | { type: 'go'; to: 'back' | 'forward' | 'reload' }
  | { type: 'close_tab'; id: string }
  | { type: 'answer_dialog'; accept: boolean; text?: string | undefined }
  /** `null` closes the list without choosing. */
  | { type: 'choose'; index: number | null };

/** Answer of POST /browsers/:id/live: lets one live view connect once. */
export type BrowserLiveTicket = { ticket: string };

/** Props of the live picture of a browser with its controls. */
export type BrowserLiveViewProps = {
  browserId: string;
  /** Tells the agent the person did what it asked for. */
  onDone?: (() => Promise<void>) | undefined;
  /** Called when the browser was closed. */
  onClosed?: ((reason: string) => void) | undefined;
};

/** Props of the dialog that shows a browser on top of a chat. */
export type BrowserDialogProps = {
  /** Null keeps it closed. */
  browserId: string | null;
  title: string;
  onDone?: (() => Promise<void>) | undefined;
  onClose: () => void;
};

/** Props of the button that opens the browser an open chat uses. */
export type ChatBrowserButtonProps = {
  sessionId: string | undefined;
};

/** What a live view can do with the picture of the page. */
export type BrowserScreenHandle = {
  draw: (jpeg: Blob) => Promise<void>;
  /** Also opens the keyboard of a phone. */
  focusKeyboard: () => void;
};

/** Props of the picture of a page, which passes on clicks and typing. */
export type BrowserScreenProps = {
  /** Size of the page, which the picture may be scaled from. */
  size: BrowserSize;
  /** Whether the person is in control. */
  active: boolean;
  onReady: (handle: BrowserScreenHandle) => void;
  onInput: (input: BrowserLiveInput) => void;
};

/** Props of what the picture of a page leaves out: questions and dropdowns. */
export type BrowserOverlayProps = {
  state: BrowserLiveState;
  onInput: (input: BrowserLiveInput) => void;
};

/** What a live view's connection tells the component around it. */
export type BrowserLiveHandlers = {
  onState: (state: BrowserLiveState) => void;
  /** Draws a picture; the next one comes once the promise settles. */
  onPicture: (jpeg: Blob) => Promise<void>;
  /** `reason` is set when the browser itself is gone. */
  onDisconnect: (reason: string | undefined) => void;
};

export type BrowserLiveConnection = {
  send: (input: BrowserLiveInput) => void;
  close: () => void;
};
