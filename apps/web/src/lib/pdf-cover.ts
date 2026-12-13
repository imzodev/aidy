import type { PdfCover } from '@aidyagent/shared-types';

/** Cover width in CSS pixels; drawn at device resolution so it stays sharp. */
const COVER_WIDTH = 176;

/**
 * Draws page 1 of a PDF to a PNG. pdf.js (and its worker) is loaded only
 * here, on the first PDF a chat shows, so it stays out of the main bundle.
 */
export async function renderPdfCover(pdfUrl: string): Promise<PdfCover> {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;

  const data = new Uint8Array(await (await fetch(pdfUrl)).arrayBuffer());
  const task = pdfjs.getDocument({ data });
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const scale = (COVER_WIDTH * (window.devicePixelRatio || 1)) / base.width;
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport }).promise;
    const blob = await new Promise<Blob | null>((done) =>
      canvas.toBlob(done, 'image/png'),
    );
    if (!blob) throw new Error('Could not draw the PDF page');
    return { imageUrl: URL.createObjectURL(blob), pageCount: pdf.numPages };
  } finally {
    await task.destroy();
  }
}
