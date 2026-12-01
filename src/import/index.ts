import type { ExtractedFile, ExtractionProgress, StudyDocument } from '../types.ts';
import { extractDocx } from './docx.ts';
import { extractImage } from './image.ts';
import { ExtractionError, LIMITS, abortError, throwIfAborted } from './limits.ts';
import { extractPdf } from './pdf.ts';
import { extractPptx } from './pptx.ts';
import { mapLimit } from './queue.ts';
import { extractPastedText, extractTextFile } from './text.ts';

export { ExtractionError, LIMITS } from './limits.ts';
export { terminateOcr } from './ocr.ts';
export type { ExtractedFile, ExtractionProgress };

const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'log']);
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif']);
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

type Kind = StudyDocument['kind'];

function extension(name: string): string {
  const match = /\.([^.\\/]+)$/.exec(name);
  return match ? match[1].toLowerCase() : '';
}

function classify(file: File): Kind {
  const ext = extension(file.name);
  if (ext === 'pdf' || file.type === 'application/pdf') return 'pdf';
  if (ext === 'docx' || file.type === DOCX_MIME) return 'docx';
  if (ext === 'pptx' || file.type === PPTX_MIME) return 'pptx';
  if (IMAGE_EXTENSIONS.has(ext) || /^image\/(png|jpeg|webp|gif|bmp|avif)$/.test(file.type)) return 'image';
  if (TEXT_EXTENSIONS.has(ext) || file.type === 'text/plain') return 'text';
  if (ext === 'doc' || ext === 'ppt' || ext === 'docm' || ext === 'pptm') {
    throw new ExtractionError(
      'unsupported',
      ext === 'doc' || ext === 'docm'
        ? `${file.name}: legacy Word .doc files are not supported. Export it as .docx or PDF, then add it again.`
        : `${file.name}: legacy PowerPoint .ppt files are not supported. Export it as .pptx or PDF, then add it again.`,
      file.name,
    );
  }
  throw new ExtractionError(
    'unsupported',
    `${file.name}: unsupported file type. Add a PDF, PNG/JPG image, DOCX, PPTX or plain-text file.`,
    file.name,
  );
}

async function extractOne(
  file: File,
  onFileProgress: (stage: string, fraction: number) => void,
  signal?: AbortSignal,
): Promise<ExtractedFile> {
  const kind = classify(file);
  if (file.size > LIMITS.maxFileBytes) {
    throw new ExtractionError(
      'too-large',
      `${file.name} is ${(file.size / 1024 / 1024).toFixed(1)} MB; the per-file limit is ${Math.round(LIMITS.maxFileBytes / 1024 / 1024)} MB.`,
      file.name,
    );
  }
  const name = file.name;

  if (kind === 'text') {
    const { pages, warnings } = await extractTextFile(file, signal);
    onFileProgress('Done', 1);
    return { name, kind, pages, warnings };
  }
  if (kind === 'docx' || kind === 'pptx') {
    throwIfAborted(signal, name);
    onFileProgress(`Unpacking ${kind.toUpperCase()}`, 0.2);
    const data = new Uint8Array(await file.arrayBuffer());
    throwIfAborted(signal, name);
    onFileProgress(`Reading ${kind === 'docx' ? 'sections' : 'slides'}`, 0.7);
    const result = kind === 'docx' ? extractDocx(data, name, signal) : extractPptx(data, name, signal);
    onFileProgress('Done', 1);
    return { name, kind, pages: result.pages, warnings: result.warnings };
  }
  if (kind === 'image') {
    const result = await extractImage(file, onFileProgress, signal);
    return { name, kind, pages: result.pages, warnings: result.warnings };
  }
  const result = await extractPdf(file, onFileProgress, signal);
  return { name, kind, pages: result.pages, warnings: result.warnings };
}

/**
 * Extract uploaded files locally, one at a time. `progress.fraction` is the
 * overall job fraction (0..1); `stage` names the current operation.
 * Aborting rejects with ExtractionError code 'cancelled' and stops OCR.
 */
export async function extractFiles(
  files: File[],
  onProgress?: (progress: ExtractionProgress) => void,
  signal?: AbortSignal,
): Promise<ExtractedFile[]> {
  if (!Array.isArray(files)) throw new ExtractionError('invalid', 'Files must be an array.');
  if (files.length === 0) return [];
  const total = files.length;
  const emit = (file: string, stage: string, fraction: number) => {
    if (!onProgress) return;
    onProgress({ file, stage, fraction: Math.max(0, Math.min(1, fraction)) });
  };

  return mapLimit(files, 1, async (file, index) => {
    throwIfAborted(signal, file?.name);
    if (!file || typeof file.arrayBuffer !== 'function') {
      throw new ExtractionError('invalid', 'One of the selected items is not a readable file.');
    }
    emit(file.name, 'Starting', index / total);
    try {
      const result = await extractOne(
        file,
        (stage, fileFraction) => emit(file.name, stage, (index + fileFraction) / total),
        signal,
      );
      emit(file.name, 'Done', (index + 1) / total);
      return result;
    } catch (error) {
      if (signal?.aborted) throw abortError(file.name);
      if (error instanceof ExtractionError) {
        if (!error.file) error.file = file.name;
        throw error;
      }
      throw new ExtractionError(
        'invalid',
        `${file.name}: ${error instanceof Error ? error.message : String(error)}`,
        file.name,
      );
    }
  }, signal);
}

export { extractPastedText };
