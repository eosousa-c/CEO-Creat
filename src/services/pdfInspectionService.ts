import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfInspectionResult {
  pageCount: number;
  sampleText: string;
  previewDataUrl?: string;
}

export async function inspectPdfFile(file: File): Promise<PdfInspectionResult> {
  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: buffer });
  const doc = await loadingTask.promise;

  const pageCount = Math.max(1, doc.numPages);
  let sampleText = '';
  let previewDataUrl: string | undefined;

  try {
    const firstPage = await doc.getPage(1);
    const textContent = await firstPage.getTextContent();
    const lines = textContent.items
      .map((item) => ('str' in item ? item.str : ''))
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (lines) {
      sampleText = lines.slice(0, 6000);
    }

    if (typeof document !== 'undefined') {
      const viewport = firstPage.getViewport({ scale: 0.45 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d');
      if (ctx) {
        await firstPage.render({ canvasContext: ctx, viewport, canvas }).promise;
        previewDataUrl = canvas.toDataURL('image/webp', 0.8);
      }
    }
  } catch {
    // Non-fatal: pageCount is already extracted accurately
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }

  return {
    pageCount,
    sampleText,
    previewDataUrl,
  };
}
