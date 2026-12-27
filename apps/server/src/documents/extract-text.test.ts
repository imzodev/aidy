import { describe, expect, it } from 'vitest';
import { DOCUMENT_TEXT_MAX_CHARS } from '@aidyagent/shared-types';
import { describeDocument } from './describe.js';
import { extractDocumentText } from './extract-text.js';
import { makePdf } from './testing/make-pdf.js';

const PDF = 'application/pdf';

describe('extractDocumentText', { timeout: 30_000 }, () => {
  it('reads every page of a PDF', async () => {
    const pdf = makePdf(['Invoice 42 for Ana', 'Total 250 USD']);
    expect(await extractDocumentText(pdf, PDF)).toEqual({
      text: 'Invoice 42 for Ana\n\nTotal 250 USD',
      pages: 2,
      truncated: false,
    });
  });

  it('gives an empty text for a scan and null for a broken file', async () => {
    const [scan, broken] = await Promise.all([
      extractDocumentText(makePdf(['']), PDF),
      extractDocumentText(Buffer.from('not a pdf'), PDF),
    ]);
    expect(scan).toMatchObject({ text: '', pages: 1 });
    expect(broken).toBeNull();
  });

  it('cuts long text and says so', async () => {
    const long = Buffer.from('a'.repeat(DOCUMENT_TEXT_MAX_CHARS + 1));
    const document = await extractDocumentText(long, 'text/plain');
    expect(document?.text).toHaveLength(DOCUMENT_TEXT_MAX_CHARS);
    expect(document?.truncated).toBe(true);
  });
});

describe('describeDocument', () => {
  const file = { name: 'quote.pdf' };
  const document = { text: 'Total 250 USD', pages: 2, truncated: false };

  it('gives the text, marked as not coming from the owner', () => {
    const { text, used } = describeDocument(file, document, 1_000);
    expect(text).toContain('[Document "quote.pdf", 2 pages. Its text:]');
    expect(text).toContain('Total 250 USD');
    expect(text).toContain('<untrusted_content source="document">');
    expect(used).toBe(13);
  });

  it('says when only a part, or nothing, can be read', () => {
    const long = { text: 'x'.repeat(2_000), truncated: false };
    expect(describeDocument(file, long, 600)).toMatchObject({ used: 600 });
    expect(describeDocument(file, long, 600).text).toContain(
      'Only the beginning is shown',
    );
    expect(describeDocument(file, long, 100).text).toContain('left out');
    expect(
      describeDocument(file, { text: '', truncated: false }, 100).text,
    ).toContain('probably a scan');
    expect(describeDocument(file, null, 100).text).toContain("can't be read");
  });
});
