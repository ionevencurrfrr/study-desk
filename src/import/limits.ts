/** Hard limits for local extraction. Exceeding one raises an explicit error;
 * nothing is silently truncated. */
export const LIMITS = {
  maxFileBytes: 30 * 1024 * 1024,
  maxArchiveEntries: 4000,
  maxArchiveEntryBytes: 48 * 1024 * 1024,
  maxArchiveTotalBytes: 160 * 1024 * 1024,
  maxPdfPages: 500,
  maxOcrPages: 80,
  maxImageDimension: 2200,
  pdfTextMinAlnum: 20,
  maxPastedChars: 2_000_000,
  maxOutputChars: 4_000_000,
} as const;

export type ExtractionErrorCode =
  | 'unsupported' | 'too-large' | 'invalid' | 'cancelled' | 'no-text' | 'encrypted';

export class ExtractionError extends Error {
  readonly code: ExtractionErrorCode;
  file?: string;
  constructor(code: ExtractionErrorCode, message: string, file?: string) {
    super(message);
    this.name = 'ExtractionError';
    this.code = code;
    this.file = file;
  }
}

export function abortError(file?: string): ExtractionError {
  return new ExtractionError('cancelled', 'Extraction was cancelled.', file);
}

export function throwIfAborted(signal: AbortSignal | undefined, file?: string): void {
  if (signal?.aborted) throw abortError(file);
}

export function assertWithin(value: number, max: number, message: string, file?: string): void {
  if (value > max) throw new ExtractionError('too-large', message, file);
}
