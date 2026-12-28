import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Response } from 'undici';
import type { fetchPublic } from '../../net/fetch';
import { createWebFetchTool } from './fetch';

const fetch = vi.fn<typeof fetchPublic>();
const webFetchTool = createWebFetchTool(fetch);
beforeEach(() => {
  fetch.mockReset();
});

const mockCtx = { agentId: 'test-agent', sessionId: 'test-session' };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeResponse(opts: {
  ok?: boolean;
  status?: number;
  statusText?: string;
  contentType?: string;
  body?: string;
}): Response {
  const body = opts.body ?? '';
  const encoder = new TextEncoder();
  const encoded = encoder.encode(body);

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoded);
      controller.close();
    },
  });

  return {
    ok: opts.ok ?? true,
    status: opts.status ?? 200,
    statusText: opts.statusText ?? 'OK',
    headers: new Headers({ 'content-type': opts.contentType ?? 'text/html' }),
    body: stream,
  } as unknown as Response;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('web_fetch tool — input validation', () => {
  it('rejects missing url', async () => {
    const result = await webFetchTool.execute({}, mockCtx);
    expect(result.ok).toBe(false);
    expect(String((result as { error: string }).error)).toMatch(
      /url is required/i,
    );
  });

  it('rejects invalid URL', async () => {
    const result = await webFetchTool.execute({ url: 'not-a-url' }, mockCtx);
    expect(result.ok).toBe(false);
    expect(String((result as { error: string }).error)).toMatch(/invalid url/i);
  });

  it('rejects file:// protocol', async () => {
    const result = await webFetchTool.execute(
      { url: 'file:///etc/passwd' },
      mockCtx,
    );
    expect(result.ok).toBe(false);
    expect(String((result as { error: string }).error)).toMatch(/not allowed/i);
  });

  it('rejects ftp:// protocol', async () => {
    const result = await webFetchTool.execute(
      { url: 'ftp://example.com/file' },
      mockCtx,
    );
    expect(result.ok).toBe(false);
    expect(String((result as { error: string }).error)).toMatch(/not allowed/i);
  });

  it.each([
    'http://localhost/admin',
    'http://127.0.0.1:8080/',
    'http://192.168.1.1/',
    'http://10.0.0.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
  ])('refuses the internal address %s', async (url) => {
    const result = await createWebFetchTool().execute({ url }, mockCtx);
    expect(result.ok).toBe(false);
    expect(String((result as { error: string }).error)).toMatch(/is blocked/);
  });
});

describe('web_fetch tool — HTTP errors', () => {
  it('returns error for HTTP 404', async () => {
    fetch.mockResolvedValue(
      makeResponse({ ok: false, status: 404, statusText: 'Not Found' }),
    );
    const result = await webFetchTool.execute(
      { url: 'https://example.com/missing' },
      mockCtx,
    );
    expect(result.ok).toBe(false);
    expect(String((result as { error: string }).error)).toMatch(/404/);
  });

  it('returns error when fetch throws (network failure)', async () => {
    fetch.mockRejectedValue(
      new TypeError('fetch failed', { cause: new Error('ECONNREFUSED') }),
    );
    const result = await webFetchTool.execute(
      { url: 'https://example.com/' },
      mockCtx,
    );
    expect(result.ok).toBe(false);
    expect(String((result as { error: string }).error)).toMatch(
      /fetch failed: ECONNREFUSED/i,
    );
  });
});

describe('web_fetch tool — format: raw', () => {
  it('returns raw body for JSON response', async () => {
    const json = JSON.stringify({ hello: 'world' });
    fetch.mockResolvedValue(
      makeResponse({ contentType: 'application/json', body: json }),
    );
    const result = await webFetchTool.execute(
      { url: 'https://api.example.com/data', format: 'raw' },
      mockCtx,
    );
    expect(result.ok).toBe(true);
    expect((result as { content: string }).content).toBe(json);
  });

  it('returns raw HTML when format is raw', async () => {
    const html = '<html><body><p>Hello</p></body></html>';
    fetch.mockResolvedValue(makeResponse({ body: html }));
    const result = await webFetchTool.execute(
      { url: 'https://example.com/', format: 'raw' },
      mockCtx,
    );
    expect(result.ok).toBe(true);
    expect((result as { content: string }).content).toBe(html);
  });
});

describe('web_fetch tool — format: text (HTML extraction)', () => {
  it('extracts text from a simple HTML page', async () => {
    const html = `<!DOCTYPE html><html><head><title>Test Page</title></head>
      <body><article><h1>Hello World</h1><p>This is a test article with enough content to be extracted by Readability properly.</p></article></body></html>`;
    fetch.mockResolvedValue(makeResponse({ body: html }));
    const result = await webFetchTool.execute(
      { url: 'https://example.com/article', format: 'text' },
      mockCtx,
    );
    expect(result.ok).toBe(true);
    const content = (result as { content: string }).content;
    expect(content).toContain('Hello World');
    expect(content).not.toContain('<h1>');
    expect(content).not.toContain('<article>');
  });

  it('returns plain text as-is (non-HTML content type)', async () => {
    const text = 'Just some plain text content.';
    fetch.mockResolvedValue(
      makeResponse({ contentType: 'text/plain', body: text }),
    );
    const result = await webFetchTool.execute(
      { url: 'https://example.com/readme.txt' },
      mockCtx,
    );
    expect(result.ok).toBe(true);
    expect((result as { content: string }).content).toBe(text);
  });
});
