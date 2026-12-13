/**
 * Language-server navigation for coding agents: go to definition, find
 * references, hover types and diagnostics, through the Language Server
 * Protocol. TypeScript/JavaScript and Python servers ship with Aidy; Go
 * (gopls) and Rust (rust-analyzer) are used when installed.
 */

export const LSP_ACTIONS = [
  'definition',
  'references',
  'hover',
  'diagnostics',
] as const;
export type LspAction = (typeof LSP_ACTIONS)[number];

export type LspLanguage = 'typescript' | 'python' | 'go' | 'rust';

/** How to start one language's server. */
export interface LspServerSpec {
  language: LspLanguage;
  command: string;
  args: string[];
  /** Files whose folder marks a project root for this language. */
  rootMarkers: string[];
  initializationOptions?: Record<string, unknown>;
  /** Told to the agent when the server isn't installed. */
  missingHint: string;
}

/** Zero-based, as the protocol counts. */
export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspLocation {
  uri: string;
  range: LspRange;
}

export interface LspDiagnostic {
  range: LspRange;
  /** 1 error, 2 warning, 3 information, 4 hint. */
  severity?: number;
  message: string;
  source?: string;
  code?: string | number;
}

/** One JSON-RPC message in either direction. */
export interface LspMessage {
  jsonrpc: '2.0';
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export const LSP_LIMITS = {
  /** First requests wait for the project to load. */
  requestTimeoutMs: 45_000,
  /** A server unused this long is stopped. */
  idleMs: 10 * 60_000,
  /** Running servers at once; the least recently used is stopped. */
  maxServers: 4,
  maxReferences: 60,
  /** How long to wait for a file's diagnostics after opening it. */
  diagnosticsWaitMs: 8_000,
  hoverChars: 3_000,
} as const;
