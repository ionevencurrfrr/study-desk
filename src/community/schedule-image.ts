/** Local-only bounds for a screenshot before OCR. Nothing here uploads a file. */

export const SCHEDULE_IMAGE_LIMITS = {
  maxBytes: 10 * 1024 * 1024,
  maxPixels: 24_000_000,
  minSide: 200,
  maxSide: 8000,
  ocrMaxSide: 3200
} as const;

const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export interface ScheduleFileInfo {
  name: string;
  type: string;
  size: number;
}

export interface PreparedScheduleImage {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  scaled: boolean;
}

export function imageContentsKind(bytes: Uint8Array): string | null {
  if (bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp';
  }
  return null;
}

export function imageFileProblem(file: ScheduleFileInfo, header?: Uint8Array | null): string | null {
  if (!ALLOWED_TYPES.has(file.type)) {
    return 'Choose a JPEG, PNG or WebP screenshot.';
  }
  if (file.size <= 0) return 'That screenshot file is empty.';
  if (file.size > SCHEDULE_IMAGE_LIMITS.maxBytes) {
    return 'That screenshot is larger than the 10 MB limit. Crop or resize it, then try again.';
  }
  if (header) {
    const actual = imageContentsKind(header);
    if (!actual) return 'Those file contents are not a readable JPEG, PNG or WebP image.';
    if (actual !== file.type) return 'This file’s contents do not match its image type. Choose the original screenshot.';
  }
  return null;
}

export function imageSizeProblem(width: number, height: number): string | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    return 'This image has no readable size.';
  }
  if (Math.min(width, height) < SCHEDULE_IMAGE_LIMITS.minSide) {
    return `This screenshot is too small to read reliably (${width}×${height}). Use an image at least ${SCHEDULE_IMAGE_LIMITS.minSide}px on each side.`;
  }
  if (Math.max(width, height) > SCHEDULE_IMAGE_LIMITS.maxSide) {
    return `This screenshot is too wide or tall (${width}×${height}). Cropping it to at most ${SCHEDULE_IMAGE_LIMITS.maxSide}px per side will help.`;
  }
  if (width * height > SCHEDULE_IMAGE_LIMITS.maxPixels) {
    return `This screenshot is over the 24 megapixels limit (${width}×${height}). Crop it, then try again.`;
  }
  return null;
}

async function decode(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(file);
  }
  const url = URL.createObjectURL(file);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('The image could not be decoded.'));
      image.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Validate and draw a locally decoded screenshot. The original File is not retained. */
export async function prepareScheduleImage(file: File): Promise<PreparedScheduleImage> {
  const fileProblem = imageFileProblem(file);
  if (fileProblem) throw new Error(fileProblem);
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const contentsProblem = imageFileProblem(file, header);
  if (contentsProblem) throw new Error(contentsProblem);

  let source: ImageBitmap | HTMLImageElement | null = null;
  try {
    source = await decode(file);
    const width = source.width;
    const height = source.height;
    const sizeProblem = imageSizeProblem(width, height);
    if (sizeProblem) throw new Error(sizeProblem);

    const scale = Math.min(1, SCHEDULE_IMAGE_LIMITS.ocrMaxSide / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser could not prepare the image for local OCR.');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source as CanvasImageSource, 0, 0, canvas.width, canvas.height);
    return { canvas, width, height, scaled: scale < 1 };
  } catch (error) {
    if (error instanceof Error && /^(Choose|That|This|Those|Use )/.test(error.message)) throw error;
    throw new Error('That screenshot could not be decoded. Try exporting it again as JPEG, PNG or WebP.');
  } finally {
    if (source && 'close' in source && typeof source.close === 'function') source.close();
  }
}
