import { ExtractionError, LIMITS, abortError, assertWithin, throwIfAborted } from './limits.ts';
import { ocrImage } from './ocr.ts';
import { IS_NODE, alnumCount, assetUrl, clampConfidence, normalizeText } from './util.ts';

export interface PdfPage { number: number; label: string; text: string; confidence?: number }

type PdfModule = typeof import('pdfjs-dist');

async function loadPdfjs(): Promise<PdfModule> {
  if (IS_NODE) {
    // Legacy build is the supported Node entry; keep the specifier dynamic so
    // the browser bundle never includes it.
    const spec: string = 'pdfjs-dist/legacy/build/pdf.mjs';
    return import(/* @vite-ignore */ spec) as Promise<PdfModule>;
  }
  return import('pdfjs-dist');
}

function isScannedText(text: string): boolean {
  return alnumCount(text) < LIMITS.pdfTextMinAlnum;
}

/** Join PDF text items into lines using their vertical position and EOL flags. */
export function pdfItemsToText(items: Array<{ str?: string; transform?: number[]; hasEOL?: boolean }>): string {
  let out = '';
  let lastY: number | undefined;
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    const y = item.transform?.[5];
    if (typeof y === 'number' && lastY !== undefined && Math.abs(y - lastY) > 2) {
      if (!out.endsWith('\n')) out += '\n';
    } else if (out && !out.endsWith('\n') && !out.endsWith(' ') && item.str && !/^\s/.test(item.str)) {
      out += ' ';
    }
    out += item.str;
    if (item.hasEOL && !out.endsWith('\n')) out += '\n';
    if (typeof y === 'number') lastY = y;
  }
  return normalizeText(out);
}

async function renderPageToCanvas(page: {
  getViewport: (p: { scale: number }) => { width: number; height: number };
  render: (p: { canvas: HTMLCanvasElement; viewport: unknown }) => { promise: Promise<void> };
}): Promise<HTMLCanvasElement> {
  if (typeof document === 'undefined') {
    throw new ExtractionError('invalid', 'OCR of a scanned PDF needs a browser canvas.');
  }
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(2, LIMITS.maxImageDimension / Math.max(base.width, base.height));
  const viewport = page.getViewport({ scale: Math.max(1, scale) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new ExtractionError('invalid', 'A 2D canvas is not available for OCR.');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, viewport }).promise;
  return canvas;
}

export async function extractPdf(
  file: File,
  onProgress: (stage: string, fraction: number) => void,
  signal?: AbortSignal,
): Promise<{ pages: PdfPage[]; warnings: string[] }> {
  throwIfAborted(signal, file.name);
  onProgress('Opening PDF', 0.02);
  const pdfjs = await loadPdfjs();

  if (!IS_NODE) {
    // Self-hosted worker; without this PDF.js would use a CDN/guessed URL.
    pdfjs.GlobalWorkerOptions.workerSrc = assetUrl('vendor/pdf/build/pdf.worker.min.mjs');
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjs.getDocument({
    data: bytes,
    // PDF.js 6 no longer evaluates PDF JavaScript at all; no eval toggle exists.
    useSystemFonts: false,
    cMapUrl: IS_NODE ? undefined : assetUrl('vendor/pdf/cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: IS_NODE ? undefined : assetUrl('vendor/pdf/standard_fonts/'),
    wasmUrl: IS_NODE ? undefined : assetUrl('vendor/pdf/wasm/'),
    verbosity: 0,
  });

  const onAbort = () => {
    void loadingTask.destroy();
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    let doc;
    try {
      doc = await loadingTask.promise;
    } catch (error) {
      if (signal?.aborted) throw abortError(file.name);
      const name = (error as { name?: string })?.name;
      const message = error instanceof Error ? error.message : String(error);
      if (name === 'PasswordException' || /password/i.test(message)) {
        throw new ExtractionError(
          'encrypted',
          `${file.name} is password-protected. Remove the password and add it again.`,
          file.name,
        );
      }
      throw new ExtractionError('invalid', `${file.name} could not be opened: ${message}`, file.name);
    }
    assertWithin(
      doc.numPages,
      LIMITS.maxPdfPages,
      `${file.name} has ${doc.numPages} pages; the limit is ${LIMITS.maxPdfPages}. Split the PDF and add the parts separately.`,
      file.name,
    );

    const pages: PdfPage[] = [];
    const warnings: string[] = [];
    let ocrPages = 0;
    let ocrTextPages = 0;

    for (let number = 1; number <= doc.numPages; number += 1) {
      throwIfAborted(signal, file.name);
      onProgress(`Reading page ${number} of ${doc.numPages}`, 0.05 + 0.85 * ((number - 1) / doc.numPages));
      const page = await doc.getPage(number);
      let text = '';
      try {
        const content = await page.getTextContent();
        text = pdfItemsToText(content.items as Array<{ str?: string; transform?: number[]; hasEOL?: boolean }>);
      } catch (error) {
        warnings.push(`Page ${number}: text layer could not be read (${error instanceof Error ? error.message : String(error)}).`);
      }

      let confidence: number | undefined;
      if (isScannedText(text)) {
        if (ocrPages >= LIMITS.maxOcrPages) {
          throw new ExtractionError(
            'too-large',
            `${file.name} needs OCR on more than ${LIMITS.maxOcrPages} pages. OCR is limited to keep memory use safe; split the PDF.`,
            file.name,
          );
        }
        if (IS_NODE || typeof document === 'undefined') {
          warnings.push(
            `Page ${number} has little or no text layer; OCR was skipped because no browser canvas is available.`,
          );
        } else {
          ocrPages += 1;
          onProgress(`Recognising scanned page ${number} (OCR)`, 0.05 + 0.85 * ((number - 1) / doc.numPages));
          const canvas = await renderPageToCanvas(page as never);
          const result = await ocrImage(canvas, (status, fraction) => {
            const withinPage = (number - 1 + fraction) / doc.numPages;
            onProgress(status === 'recognizing text' ? `Recognising scanned page ${number} (OCR)` : status,
              0.05 + 0.85 * withinPage);
          }, signal);
          if (result.text && alnumCount(result.text) > alnumCount(text)) {
            text = result.text;
            confidence = result.confidence;
            ocrTextPages += 1;
          } else if (!text && result.text) {
            text = result.text;
            confidence = result.confidence;
            ocrTextPages += 1;
          }
          for (const warning of result.warnings) {
            if (!warnings.includes(warning)) warnings.push(warning);
          }
        }
      }

      pages.push({
        number,
        label: `Page ${number}`,
        text,
        ...(confidence !== undefined ? { confidence } : {}),
      });
      page.cleanup();
    }

    if (ocrPages > 0) {
      warnings.unshift(
        `${ocrPages} scanned page${ocrPages === 1 ? '' : 's'} had little or no text layer and ${ocrTextPages > 0 ? 'were read with OCR' : 'could not be read reliably'}.`,
      );
    }
    if (pages.every((p) => !p.text.trim())) {
      throw new ExtractionError(
        'no-text',
        IS_NODE
          ? `${file.name} has no text layer. Scanned-PDF OCR runs in the browser.`
          : `${file.name} has no readable text, even with OCR.`,
        file.name,
      );
    }
    onProgress('Done', 1);
    return { pages, warnings };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try {
      await loadingTask.destroy();
    } catch {
      /* already destroyed by abort */
    }
  }
}
