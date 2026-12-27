/** Server events that tell a page to refetch what it shows. */

import { createEffect, onCleanup } from 'solid-js';
import { useWebSocketContext } from './ws-provider';

/**
 * Call `handler` with the payload of every event of this type. Also fires
 * (with `null`) when the WebSocket reconnects, since events may have been
 * missed while it was down.
 */
export function onServerEvent<T>(
  type: string,
  handler: (payload: T | null) => void,
): void {
  const ws = useWebSocketContext();
  createEffect(() => {
    const client = ws.client();
    if (!client) return;
    const off = client.on<{ payload?: T }>(type, (message) => {
      if (message?.payload) handler(message.payload);
    });
    onCleanup(off);
  });
  let wasConnected = ws.isConnected();
  createEffect(() => {
    const connected = ws.isConnected();
    if (connected && !wasConnected) handler(null);
    wasConnected = connected;
  });
}
