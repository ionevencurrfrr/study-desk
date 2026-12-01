import { ExtractionError, LIMITS, throwIfAborted } from './limits.ts';
import { ocrImage } from './ocr.ts';
import { IS_NODE } from './util.ts';

export interface ImagePage { number: number; label: string; text: string; confidence?: number }

async function imageToCanvas(file: File): Promise<HTMLCanvasElement> {
  if (typeof document === 'undefined') {
    throw new ExtractionError('invalid', 'Image decoding needs a browser canvas.', file.name);
  }
  let source: ImageBitmap | HTMLImageElement;
  if (typeof createImageBitmap === 'function') {
    source = await createImageBitmap(file);
  } else {
    const url = URL.createObjectURL(file);
    try {
      source = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('image could not be decoded'));
        img.src = url;
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const width = 'width' in source ? source.width : 0;
  const height = 'height' in source ? source.height : 0;
  if (!width || !height) throw new ExtractionError('invalid', 'This image has no size.', file.name);
  const scale = Math.min(1, LIMITS.maxImageDimension / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new ExtractionError('invalid', 'A 2D canvas is not available.', file.name);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source as CanvasImageSource, 0, 0, canvas.width, canvas.height);
  if ('close' in source && typeof source.close === 'function') source.close();
  return canvas;
}

/** OCR a single image. Node passes bytes straight to Tesseract (used by tests). */
export async function extractImage(
  file: File,
  onProgress: (stage: string, fraction: number) => void,
  signal?: AbortSignal,
): Promise<{ pages: ImagePage[]; warnings: string[] }> {
  throwIfAborted(signal, file.name);
  onProgress('Preparing image', 0.1);
  const source = IS_NODE ? new Uint8Array(await file.arrayBuffer()) : await imageToCanvas(file);
  throwIfAborted(signal, file.name);
  onProgress('Recognising text (OCR)', 0.3);
  const result = await ocrImage(source, (status, fraction) => {
    onProgress(status === 'recognizing text' ? 'Recognising text (OCR)' : status, 0.3 + fraction * 0.65);
  }, signal);
  throwIfAborted(signal, file.name);
  if (!result.text) {
    throw new ExtractionError('no-text', `No readable text was found in ${file.name}.`, file.name);
  }
  onProgress('Done', 1);
  return {
    pages: [{ number: 1, label: 'Image', text: result.text, confidence: result.confidence }],
    warnings: result.warnings,
  };
}
