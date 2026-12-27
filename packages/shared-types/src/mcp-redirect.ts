import type { McpRedirect } from './mcp.js';

/** Path (on Aidy's address) that a sign-in page sends the browser back to. */
export const MCP_OAUTH_CALLBACK_PATH = '/api/mcp/oauth/callback';

const DEFAULT_PORT = '3001';
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Endings only used inside a home or office network. */
const PRIVATE_NAME =
  /\.(local|localdomain|localhost|lan|home|internal|intranet|corp|private|test|arpa)$/;

/**
 * Where Google may send the browser after sign-in. It only accepts https
 * addresses with a public name, and localhost. For an Aidy opened any other
 * way, such as by IP address, it is sent to localhost: that page doesn't load,
 * but its address holds what Aidy needs, so the person pastes it back.
 */
export function googleRedirect(origin: string): McpRedirect {
  const { protocol, hostname, port } = new URL(origin);
  const accepted =
    LOOPBACK.has(hostname) ||
    (protocol === 'https:' &&
      hostname.includes('.') &&
      !/^[\d.]+$/.test(hostname) &&
      !hostname.startsWith('[') &&
      !PRIVATE_NAME.test(hostname));
  const base = accepted ? origin : `http://localhost:${port || DEFAULT_PORT}`;
  return {
    url: new URL(MCP_OAUTH_CALLBACK_PATH, base).toString(),
    pasteBack: !accepted,
  };
}
