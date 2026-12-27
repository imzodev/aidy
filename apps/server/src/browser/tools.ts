/**
 * Playwright's own browser tools, run inside Aidy instead of as a program.
 */

import { mkdir, readFile, unlink } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createConnection } from '@playwright/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { BrowserContext } from 'playwright-core';
import { BROWSER_HANDOVER_TOOL } from '@aidyagent/shared-types';
import type { McpToolDefinition, McpToolResult } from '../mcp/client';

/** Folder in the workspace for downloads and logs. */
const FILES_FOLDER = 'browser';
const CALL_TIMEOUT_MS = 3 * 60_000;
/** Longer pages are read with a call of their own. */
const PAGE_SHOWN_MAX = 12_000;

/**
 * Runs code in the program the tools run in, not in the page. Here that is
 * Aidy itself. `browser_evaluate` runs code in the page.
 */
const LEFT_OUT = new Set(['browser_run_code', 'browser_run_code_unsafe']);

const HANDOVER: McpToolDefinition = {
  name: BROWSER_HANDOVER_TOOL,
  description:
    "Ask the person to do a step in this browser that you can't or shouldn't do yourself: sign in, type a password or a code, pass a CAPTCHA, pay. They see the page you are on, take over and hand it back; you are told when they are done. Go to the right page first. Use this instead of asking for a password in the chat.",
  inputSchema: {
    type: 'object',
    properties: {
      reason: {
        type: 'string',
        description:
          'What they have to do, in one or two sentences, in their language',
      },
    },
    required: ['reason'],
  },
};

export type BrowserTools = {
  call: (
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<McpToolResult>;
  close: () => Promise<void>;
};

async function connect(
  getContext: () => Promise<BrowserContext>,
  filesDir: string,
): Promise<Client> {
  const server = await createConnection(
    {
      outputDir: join(filesDir, FILES_FOLDER),
      // Otherwise a page could offer the agent tools of its own.
      webmcp: false,
    },
    getContext,
  );
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: 'aidy', version: '1.0.0' },
    { capabilities: { roots: {} } },
  );
  // Playwright only reads and writes files below these folders.
  client.setRequestHandler(ListRootsRequestSchema, () => ({
    roots: [{ uri: pathToFileURL(filesDir).href, name: 'workspace' }],
  }));
  await server.connect(theirs);
  await client.connect(ours);
  return client;
}

/** The tools an agent gets. Works without a browser. */
export async function listBrowserTools(): Promise<McpToolDefinition[]> {
  const client = await connect(
    () => Promise.reject(new Error('No browser is open')),
    process.cwd(),
  );
  try {
    const { tools } = await client.listTools();
    return [
      ...tools
        .filter((tool) => !LEFT_OUT.has(tool.name))
        .map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          ...(tool.annotations?.readOnlyHint === true && { readOnly: true }),
        })),
      HANDOVER,
    ];
  } finally {
    await client.close();
  }
}

/** Connects Playwright's tools to a browser (or to one chat's view of it). */
export async function connectTools(
  context: BrowserContext,
  filesDir: string,
): Promise<BrowserTools> {
  await mkdir(filesDir, { recursive: true });
  const listening = new Set(process.listeners('unhandledRejection'));
  const client = await connect(async () => context, filesDir);
  // Playwright only sets itself up at the first call.
  await client.callTool({
    name: 'browser_tabs',
    arguments: { action: 'list' },
  });
  stopListening(listening);
  return {
    call: async (name, args, signal) => {
      if (LEFT_OUT.has(name)) throw new Error(`Unknown tool: ${name}`);
      const result = (await client.callTool(
        { name, arguments: args },
        undefined,
        { timeout: CALL_TIMEOUT_MS, ...(signal && { signal }) },
      )) as McpToolResult;
      return withPage(result, filesDir);
    },
    close: () => client.close(),
  };
}

/**
 * Playwright reports every unhandled error of the program it runs in as if the
 * page had caused it. Here those are Aidy's own, which are none of the agent's
 * business, and the server logs them already.
 */
function stopListening(before: ReadonlySet<unknown>): void {
  for (const listener of process.listeners('unhandledRejection')) {
    if (!before.has(listener)) process.off('unhandledRejection', listener);
  }
}

const PAGE_FILE = /^- \[Snapshot\]\((.+\.yml)\)$/m;

/**
 * After an action, Playwright puts the description of the page into a file and
 * gives the agent its name. This puts the description itself in its place.
 */
async function withPage(
  result: McpToolResult,
  filesDir: string,
): Promise<McpToolResult> {
  const content = await Promise.all(
    result.content.map(async (part) => {
      if (part.type !== 'text') return part;
      const file = PAGE_FILE.exec(part.text)?.[1];
      if (!file) return part;
      const path = isAbsolute(file) ? file : resolve(filesDir, file);
      const page = await readFile(path, 'utf-8').catch(() => undefined);
      if (page === undefined) return part;
      await unlink(path).catch(() => {
        // Only takes up space.
      });
      const shown =
        page.length <= PAGE_SHOWN_MAX
          ? `\`\`\`yaml\n${page.trimEnd()}\n\`\`\``
          : `The page is long (${page.length} characters). Read it with browser_snapshot, or look for something in it with browser_find.`;
      return { ...part, text: part.text.replace(PAGE_FILE, () => shown) };
    }),
  );
  return { ...result, content };
}
