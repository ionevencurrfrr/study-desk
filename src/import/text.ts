import { ExtractionError, LIMITS, assertWithin } from './limits.ts';
import { decodeTextBuffer, normalizeText } from './util.ts';

export interface TextPage { number: number; label: string; text: string }

export function extractPastedText(text: string, name = 'Pasted text'): {
  name: string; kind: 'text'; pages: TextPage[]; warnings: string[];
} {
  if (typeof text !== 'string') {
    throw new ExtractionError('invalid', 'Pasted text must be a string.');
  }
  assertWithin(
    text.length,
    LIMITS.maxPastedChars,
    `This text is ${text.length.toLocaleString()} characters; the limit is ${LIMITS.maxPastedChars.toLocaleString()}. Split it into smaller notes.`,
  );
  const normalized = normalizeText(text);
  if (!normalized) {
    throw new ExtractionError('no-text', 'There is no text to add.');
  }
  return {
    name: name.trim() || 'Pasted text',
    kind: 'text',
    pages: [{ number: 1, label: 'Pasted text', text: normalized }],
    warnings: [],
  };
}

export async function extractTextFile(
  file: File,
  signal?: AbortSignal,
): Promise<{ pages: TextPage[]; warnings: string[] }> {
  if (signal?.aborted) throw new ExtractionError('cancelled', 'Extraction was cancelled.', file.name);
  const text = decodeTextBuffer(await file.arrayBuffer());
  if (text.length > LIMITS.maxPastedChars) {
    throw new ExtractionError(
      'too-large',
      `${file.name} is ${text.length.toLocaleString()} characters; the plain-text limit is ${LIMITS.maxPastedChars.toLocaleString()}.`,
      file.name,
    );
  }
  const normalized = normalizeText(text);
  if (!normalized) {
    throw new ExtractionError('no-text', `${file.name} contains no readable text.`, file.name);
  }
  return {
    pages: [{ number: 1, label: 'Text', text: normalized }],
    warnings: [],
  };
}
