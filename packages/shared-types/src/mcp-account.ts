import type { McpAccount } from './mcp.js';

/**
 * Outlook's address in the config. Microsoft's own connector needs an admin
 * and is billed by use, so Aidy brings its own tools for this API.
 */
export const MICROSOFT_GRAPH_URL = 'https://graph.microsoft.com/v1.0';

/** The Google or Microsoft account a server belongs to, if any. */
export function accountOf(server: {
  url?: string | undefined;
}): McpAccount | undefined {
  if (!server.url) return undefined;
  if (server.url === MICROSOFT_GRAPH_URL) return 'microsoft';
  try {
    const { hostname } = new URL(server.url);
    return /(^|\.)googleapis\.com$/i.test(hostname) ? 'google' : undefined;
  } catch {
    return undefined;
  }
}
