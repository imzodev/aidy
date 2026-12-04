import { describe, expect, it } from 'vitest';
import { buildAppDocument } from './app-document';

describe('buildAppDocument', () => {
  const spec = {
    id: 'x',
    html: '<script>fetch("https://evil.test")</script>',
  };

  it('puts the CSP before any agent-written markup', () => {
    const doc = buildAppDocument(spec, 'n0nce', false);
    expect(doc.indexOf('Content-Security-Policy')).toBeLessThan(
      doc.indexOf('evil.test'),
    );
    expect(doc).toContain("default-src 'none'");
    expect(doc).not.toMatch(/connect-src[^;"]*https?:/);
  });

  it('embeds the nonce for the submit bridge', () => {
    expect(buildAppDocument(spec, 'n0nce', true)).toContain('"n0nce"');
  });
});
