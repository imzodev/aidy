/** API client for the agents' browsers (see the server's BrowserService). */

import {
  BROWSER_LIVE_PATH,
  type BrowserLiveConnection,
  type BrowserLiveHandlers,
  type BrowserLiveMessage,
  type BrowserLiveTicket,
  type BrowserOverview,
} from '@aidyagent/shared-types';
import { API_BASE } from './api';
import { getStoredToken } from './auth-token';
import { resolveBaseUrl } from './ws-provider';

async function request(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
): Promise<Response> {
  const token = getStoredToken();
  const response = await fetch(`${API_BASE}/api/browsers${path}`, {
    method,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (response.ok) return response;
  const body = (await response.json().catch(() => ({}))) as {
    error?: string | { message?: string };
  };
  const reason =
    typeof body.error === 'string' ? body.error : body.error?.message;
  throw new Error(reason ?? `The server answered: ${response.statusText}`);
}

const byId = (id: string): string => `/${encodeURIComponent(id)}`;

export async function getBrowsers(): Promise<BrowserOverview> {
  const response = await request('GET', '');
  return (await response.json()) as BrowserOverview;
}

/** Starts downloading Chromium; the overview shows how it goes. */
export async function installBrowser(): Promise<void> {
  await request('POST', '/install');
}

export async function closeBrowser(id: string): Promise<void> {
  await request('POST', `${byId(id)}/close`);
}

/** Deletes the sign-ins and everything else a browser keeps. */
export async function forgetBrowser(id: string): Promise<void> {
  await request('DELETE', `${byId(id)}/data`);
}

/** Opens a browser if needed, and shows it live. */
export async function connectToBrowser(
  id: string,
  handlers: BrowserLiveHandlers,
): Promise<BrowserLiveConnection> {
  const response = await request('POST', `${byId(id)}/live`);
  const { ticket } = (await response.json()) as BrowserLiveTicket;
  const url = new URL(BROWSER_LIVE_PATH, resolveBaseUrl());
  url.searchParams.set('ticket', ticket);

  const socket = new WebSocket(url);
  let closedBecause: string | undefined;
  let left = false;
  const connection: BrowserLiveConnection = {
    send: (input) => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(input));
      }
    },
    close: () => {
      left = true;
      socket.close();
    },
  };
  socket.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
    if (data instanceof Blob) {
      void handlers
        .onPicture(data)
        // One broken picture mustn't stop the next.
        .catch(() => {})
        .then(() => connection.send({ type: 'drawn' }));
      return;
    }
    const message = JSON.parse(String(data)) as BrowserLiveMessage;
    if (message.type === 'state') handlers.onState(message);
    else closedBecause = message.reason;
  });
  socket.addEventListener('close', () => {
    if (!left) handlers.onDisconnect(closedBecause);
  });
  return connection;
}
