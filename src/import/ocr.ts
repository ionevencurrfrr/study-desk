import { ExtractionError, LIMITS, abortError, throwIfAborted } from './limits.ts';
import { IS_NODE, assetUrl, clampConfidence, normalizeText } from './util.ts';

type TesseractWorker = Awaited<ReturnType<typeof import('tesseract.js').createWorker>>;
export type OcrSource = HTMLCanvasElement | HTMLImageElement | OffscreenCanvas | Uint8Array;

let workerPromise: Promise<TesseractWorker> | null = null;
let activeProgress: ((status: string, fraction: number) => void) | null = null;

const NODE_LANG_DIR = 'node_modules/@tesseract.js-data/eng/4.0.0_best_int';

async function nodeLangPath(): Promise<string> {
  const fsSpec: string = 'node:fs';
  const pathSpec: string = 'node:path';
  const [{ existsSync }, path] = await Promise.all([
    import(/* @vite-ignore */ fsSpec),
    import(/* @vite-ignore */ pathSpec),
  ]);
  const proc = (globalThis as { process?: { cwd?: () => string } }).process;
  const dir = path.resolve(proc?.cwd?.() ?? '.', NODE_LANG_DIR);
  if (!existsSync(path.join(dir, 'eng.traineddata.gz'))) {
    throw new ExtractionError(
      'invalid',
      'The English Tesseract data is missing. Run `npm run prepare:assets` first.',
    );
  }
  return dir;
}

function logger(message: { status: string; progress: number }) {
  const status = message.status || 'recognizing text';
  const progress = Number.isFinite(message.progress) ? message.progress : 0;
  activeProgress?.(status, progress);
}

async function createOcrWorker(): Promise<TesseractWorker> {
  const { createWorker } = await import('tesseract.js');
  const options: Record<string, unknown> = {
    gzip: true,
    logger,
    errorHandler: (error: unknown) => console.warn('[study-desk] OCR worker error', error),
  };
  if (IS_NODE) {
    options.langPath = await nodeLangPath();
    options.cacheMethod = 'none';
  } else {
    // Self-hosted copies made by scripts/prepare-assets.mjs; no CDN is contacted.
    options.workerPath = assetUrl('vendor/tesseract/dist/worker.min.js');
    options.corePath = assetUrl('vendor/tesseract/core');
    // Tesseract appends `<lang>.traineddata.gz`; copy keeps the 4.0.0_best_int dir.
    options.langPath = assetUrl('vendor/tesseract/lang/4.0.0_best_int');
    options.workerBlobURL = false;
  }
  const worker = await createWorker('eng', 1, options as never);
  await worker.setParameters({ preserve_interword_spaces: '1' });
  return worker;
}

async function getWorker(): Promise<TesseractWorker> {
  if (!workerPromise) {
    workerPromise = createOcrWorker().catch((error) => {
      workerPromise = null;
      throw error;
    });
  }
  return workerPromise;
}

async function terminateWorkerSoon(worker: TesseractWorker): Promise<void> {
  // A busy Tesseract worker may never acknowledge termination (the job is
  // blocked inside WASM), so never let cleanup hang the caller forever.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      worker.terminate(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 3000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Stop the warm worker (used by tests and on page unload). */
export async function terminateOcr(): Promise<void> {
  const pending = workerPromise;
  workerPromise = null;
  activeProgress = null;
  if (!pending) return;
  try {
    await terminateWorkerSoon(await pending);
  } catch {
    /* worker already failed */
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    void terminateOcr();
  }, { once: true });
}

/**
 * Real Tesseract.js OCR. English only. Handwriting is recognised poorly;
 * callers receive a warning so the review UI can ask for a human check.
 */
export async function ocrImage(
  source: OcrSource,
  onProgress: (status: string, fraction: number) => void,
  signal?: AbortSignal,
): Promise<{ text: string; confidence?: number; warnings: string[] }> {
  throwIfAborted(signal);
  let rejectAbort: ((reason: ExtractionError) => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  const onAbort = () => {
    rejectAbort?.(abortError());
    void terminateOcr();
  };
  if (signal) {
    if (signal.aborted) throw abortError();
    signal.addEventListener('abort', onAbort, { once: true });
  }
  let worker: TesseractWorker;
  try {
    activeProgress = (status, progress) => onProgress(status, progress);
    // A worker cold start can also be cancelled: race it against the signal.
    worker = await Promise.race([getWorker(), aborted]);
  } catch (error) {
    activeProgress = null;
    signal?.removeEventListener('abort', onAbort);
    if (signal?.aborted) throw abortError();
    if (error instanceof ExtractionError) throw error;
    throw new ExtractionError(
      'invalid',
      `OCR could not start: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  activeProgress = (status, progress) => onProgress(status, progress);
  try {
    throwIfAborted(signal);
    // terminateOcr kills a busy worker without the pending recognize() ever
    // settling, so cancellation must reject the caller directly.
    const recognition = worker.recognize(source).catch((error: unknown) => {
      if (signal?.aborted) throw abortError();
      throw error;
    });
    const result = await Promise.race([recognition, aborted]);
    if (signal?.aborted) throw abortError();
    const text = normalizeText(result.data.text ?? '');
    const confidence = clampConfidence(result.data.confidence);
    const warnings = [
      'OCR is English-only and may misread handwriting; compare it with the source before studying.',
    ];
    if (confidence !== undefined && confidence < 70) {
      warnings.push(`Low OCR confidence (${confidence}%). Review this text for mistakes.`);
    }
    if (!text) {
      warnings.push('OCR found no readable text in this part.');
    }
    return { text, confidence, warnings };
  } catch (error) {
    if (signal?.aborted) throw abortError();
    if (error instanceof ExtractionError) throw error;
    throw new ExtractionError(
      'invalid',
      `OCR failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    signal?.removeEventListener('abort', onAbort);
    activeProgress = null;
  }
}

export function ocrPageLimitReached(used: number): boolean {
  return used >= LIMITS.maxOcrPages;
}
