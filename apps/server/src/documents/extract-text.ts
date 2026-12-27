import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  DOCUMENT_TEXT_MAX_CHARS,
  type DocumentText,
} from '@aidyagent/shared-types';

const PDF_TIMEOUT_MS = 20_000;
const PDF_PAGES_MAX = 200;
const PDF_MEMORY_MB = 512;

/**
 * Plain JavaScript in a string, so there is no separate file for the npm
 * bundle to miss. It stops reading once there is more text than is used.
 */
const PDF_WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  const { getDocumentProxy } = await import(workerData.library);
  const pdf = await getDocumentProxy(workerData.bytes, { verbosity: 0 });
  const last = Math.min(pdf.numPages, workerData.maxPages);
  let text = '';
  let page = 1;
  for (; page <= last && text.length <= workerData.maxChars; page++) {
    const content = await (await pdf.getPage(page)).getTextContent();
    for (const item of content.items) {
      text += (item.str ?? '') + (item.hasEOL ? '\\n' : '');
    }
    text += '\\n\\n';
  }
  return { text, pages: pdf.numPages, allRead: page > pdf.numPages };
})().then(
  (result) => parentPort.postMessage(result),
  () => parentPort.postMessage(null),
);
`;

let pdfQueue: Promise<unknown> = Promise.resolve();

/**
 * Reads a PDF in a worker with limited time and memory: the file can come from
 * a stranger, and one made to be slow or huge must not take the server down.
 */
function readPdf(bytes: Uint8Array): Promise<DocumentText | null> {
  const run = () =>
    new Promise<DocumentText | null>((resolve) => {
      const library = createRequire(import.meta.url).resolve('unpdf');
      const worker = new Worker(PDF_WORKER, {
        eval: true,
        workerData: {
          library: pathToFileURL(library).href,
          // A copy without Node's Buffer type, which the library refuses.
          bytes: new Uint8Array(bytes),
          maxPages: PDF_PAGES_MAX,
          maxChars: DOCUMENT_TEXT_MAX_CHARS,
        },
        resourceLimits: { maxOldGenerationSizeMb: PDF_MEMORY_MB },
      });
      const finish = (result: DocumentText | null) => {
        clearTimeout(timer);
        void worker.terminate();
        resolve(result);
      };
      const timer = setTimeout(() => finish(null), PDF_TIMEOUT_MS);
      worker.once('error', () => finish(null));
      worker.once('exit', () => finish(null));
      worker.once(
        'message',
        (result: { text: string; pages: number; allRead: boolean } | null) =>
          finish(
            result && {
              ...clip(result.text, !result.allRead),
              pages: result.pages,
            },
          ),
      );
    });
  // One at a time: each may use a lot of memory.
  const result = pdfQueue.then(run);
  pdfQueue = result.catch(() => undefined);
  return result;
}

function clip(text: string, moreFollows = false): DocumentText {
  const clean = text
    .replaceAll('\0', '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return {
    text: clean.slice(0, DOCUMENT_TEXT_MAX_CHARS),
    truncated: moreFollows || clean.length > DOCUMENT_TEXT_MAX_CHARS,
  };
}

/**
 * The text of a PDF or text file. Null when it can't be read; a scan gives an
 * empty text.
 */
export async function extractDocumentText(
  bytes: Uint8Array,
  mimeType: string,
): Promise<DocumentText | null> {
  if (mimeType === 'application/pdf') {
    return readPdf(bytes).catch(() => null);
  }
  if (mimeType === 'text/plain') {
    return clip(new TextDecoder('utf-8').decode(bytes));
  }
  return null;
}
