import { unzipSync } from 'fflate';
import { ExtractionError, LIMITS } from './limits.ts';
import { decodeTextBuffer } from './util.ts';

const ZIP_MAGIC = [0x50, 0x4b];

export interface ZipTextResult {
  files: Map<string, string>;
  entries: number;
  compressedBytes: number;
  warnings: string[];
}

/**
 * Unzip only the requested OOXML parts, under hard per-entry/total/count limits.
 * Entry sizes are checked from the central directory before inflating; a limit
 * breach throws instead of truncating. XML is rejected if it contains a DTD or
 * entity declaration, so no external entity can be resolved.
 */
export function readZipTextEntries(
  data: Uint8Array,
  wanted: (name: string) => boolean,
  label: string,
  signal?: AbortSignal,
): ZipTextResult {
  if (signal?.aborted) throw new ExtractionError('cancelled', 'Extraction was cancelled.', label);
  if (data.length < 4 || data[0] !== ZIP_MAGIC[0] || data[1] !== ZIP_MAGIC[1]) {
    throw new ExtractionError('invalid', `${label} is not a valid Office (ZIP) file.`, label);
  }
  const files = new Map<string, string>();
  let entries = 0;
  let total = 0;
  let compressedBytes = 0;
  try {
    const raw = unzipSync(data, {
      filter(file) {
        entries += 1;
        compressedBytes += file.size;
        if (entries > LIMITS.maxArchiveEntries) {
          throw new ExtractionError(
            'too-large',
            `${label} has more than ${LIMITS.maxArchiveEntries} internal files and was not opened.`,
            label,
          );
        }
        if (file.originalSize > LIMITS.maxArchiveEntryBytes) {
          throw new ExtractionError(
            'too-large',
            `${label} contains an internal file larger than ${Math.round(LIMITS.maxArchiveEntryBytes / 1024 / 1024)} MB and was not opened.`,
            label,
          );
        }
        total += file.originalSize;
        if (total > LIMITS.maxArchiveTotalBytes) {
          throw new ExtractionError(
            'too-large',
            `${label} expands beyond ${Math.round(LIMITS.maxArchiveTotalBytes / 1024 / 1024)} MB and was not opened.`,
            label,
          );
        }
        return wanted(file.name);
      },
    });
    for (const [name, bytes] of Object.entries(raw)) {
      const xml = decodeTextBuffer(bytes);
      if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
        throw new ExtractionError(
          'invalid',
          `${label} contains an XML document type declaration, which is not allowed.`,
          label,
        );
      }
      files.set(name, xml);
    }
  } catch (error) {
    if (error instanceof ExtractionError) throw error;
    throw new ExtractionError(
      'invalid',
      `${label} could not be unzipped safely: ${error instanceof Error ? error.message : String(error)}`,
      label,
    );
  }
  return {
    files,
    entries,
    compressedBytes,
    warnings: entries > 1000 ? [`${label} contains ${entries} internal files; only text parts were read.`] : [],
  };
}

export function parseXml(xml: string, label: string): Document {
  if (typeof DOMParser === 'undefined') {
    throw new ExtractionError('invalid', 'XML parsing is unavailable in this environment.', label);
  }
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const error = elementsByLocalName(doc, 'parsererror')[0];
  if (error || !doc.documentElement) {
    throw new ExtractionError('invalid', `${label} contains malformed XML.`, label);
  }
  return doc;
}

export function elementsByLocalName(root: Document | Element, localName: string): Element[] {
  return Array.from(root.getElementsByTagName('*')).filter(
    (element) => element.localName === localName || element.nodeName === localName,
  );
}

export function childElements(element: Element, localName: string): Element[] {
  return Array.from(element.children).filter(
    (child) => child.localName === localName || child.nodeName === localName,
  );
}

export function firstDescendant(element: Element | Document, localName: string): Element | undefined {
  return elementsByLocalName(element, localName)[0];
}

export function attr(element: Element, name: string): string | undefined {
  const direct = element.getAttribute(name);
  if (direct !== null) return direct;
  for (const attribute of Array.from(element.attributes)) {
    if (attribute.localName === name) return attribute.value;
  }
  return undefined;
}

/** Resolve an OPC relationship target against the part that owns the rels file. */
export function resolvePartTarget(baseDir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const stack = baseDir.split('/').filter(Boolean);
  for (const piece of target.split('/')) {
    if (!piece || piece === '.') continue;
    if (piece === '..') stack.pop();
    else stack.push(piece);
  }
  return stack.join('/');
}

/** Collapse runs/nodes that Office splits across tags into readable paragraph text. */
export function officeParagraphText(paragraph: Element): string {
  let out = '';
  const visit = (node: Node) => {
    if (node.nodeType === 3) {
      out += node.nodeValue ?? '';
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as Element;
    const name = element.localName;
    if (name === 'del' || name === 'instrText') return;
    if (name === 'tab') {
      out += '\t';
      return;
    }
    if (name === 'br' || name === 'cr') {
      out += '\n';
      return;
    }
    for (const child of Array.from(element.childNodes)) visit(child);
  };
  for (const child of Array.from(paragraph.childNodes)) visit(child);
  return out.replace(/[ \t]+\n/g, '\n').trim();
}
