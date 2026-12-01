import { ExtractionError } from './limits.ts';

const nodeProcess = (globalThis as { process?: { versions?: { node?: string } } }).process;

export const IS_NODE = typeof window === 'undefined' && !!nodeProcess?.versions?.node;

/** Resolve a file copied into public/ against the deployed document base (Vite base './'). */
export function assetUrl(relative: string): string {
  const base = typeof document !== 'undefined' && document.baseURI
    ? document.baseURI
    : 'http://localhost/';
  return new URL(relative.replace(/^\/+/, ''), base).href;
}

export function decodeTextBuffer(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('windows-1252').decode(bytes);
    } catch {
      throw new ExtractionError('invalid', 'This text file is not valid UTF-8 or Windows-1252.');
    }
  }
}

export function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function alnumCount(text: string): number {
  const m = text.match(/[\p{L}\p{N}]/gu);
  return m ? m.length : 0;
}

export function clampConfidence(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function basename(name: string): string {
  return name.replace(/\\/g, '/').split('/').pop() || name;
}
