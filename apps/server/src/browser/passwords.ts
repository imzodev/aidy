import type { Page } from 'playwright-core';
import type { McpToolResult } from '../mcp/client';

/**
 * Keeps passwords the person types from the agent. Playwright describes a page
 * to the agent with the contents of its fields, password fields included.
 */

const HIDDEN = '••••••';
/** Shorter ones are only hidden where they are a field's whole content. */
const HIDE_ANYWHERE_FROM = 6;
const READ_TIMEOUT_MS = 1_000;

/** What is in the page's password fields now. */
export async function readPasswords(page: Page): Promise<string[]> {
  const read = Promise.all(
    page.frames().map((frame) =>
      frame
        .evaluate(() =>
          Array.from(
            document.querySelectorAll<HTMLInputElement>(
              'input[type="password"]',
            ),
            (field) => field.value,
          ),
        )
        // A frame that is loading or gone has nothing to hide.
        .catch(() => [] as string[]),
    ),
  );
  const timeout = new Promise<string[][]>((resolve) => {
    setTimeout(() => resolve([]), READ_TIMEOUT_MS).unref();
  });
  const found = await Promise.race([read, timeout]);
  return found.flat().filter((value) => value.length > 0);
}

const escape = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function hideIn(text: string, passwords: ReadonlySet<string>): string {
  let hidden = text;
  // The longest first, so none is left half visible.
  const ordered = [...passwords].sort((a, b) => b.length - a.length);
  for (const password of ordered) {
    const written = new Set([
      password,
      // In the description of a page, which is YAML.
      JSON.stringify(password).slice(1, -1),
      // In what a form sent, which the agent can look at too.
      encodeURIComponent(password),
      new URLSearchParams({ p: password }).toString().slice(2),
    ]);
    for (const form of written) {
      hidden =
        form.length >= HIDE_ANYWHERE_FROM
          ? hidden.replaceAll(form, HIDDEN)
          : hidden.replace(
              new RegExp(`(: ["']?)${escape(form)}(["']?)$`, 'gm'),
              `$1${HIDDEN}$2`,
            );
    }
  }
  return hidden;
}

export function hidePasswords(
  result: McpToolResult,
  passwords: ReadonlySet<string>,
): McpToolResult {
  if (passwords.size === 0) return result;
  return {
    ...result,
    content: result.content.map((part) =>
      part.type === 'text'
        ? { ...part, text: hideIn(part.text, passwords) }
        : part,
    ),
  };
}
