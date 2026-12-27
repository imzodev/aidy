import type { McpSignInCodeStatus } from './mcp.js';

/** A sign-in that waits for the person to type its code. */
export type MicrosoftSignIn = McpSignInCodeStatus & { cancelled: boolean };

/** Why Microsoft refused a sign-in or a renewal. */
export type MicrosoftLoginError = { code: string; message: string };

/** A call to Microsoft Graph. */
export type GraphRequest = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  query?: Record<string, string>;
  body?: unknown;
  /** How to answer, e.g. in which time zone. */
  prefer?: string[];
};
