import { ExtractionError } from './limits.ts';
import {
  attr, childElements, elementsByLocalName, officeParagraphText, parseXml, readZipTextEntries,
} from './zip.ts';

export interface OfficePage { number: number; label: string; text: string }

const HEADING_STYLE = /^(?:title|heading\s*[1-9]|heading[1-9]|h[1-9])$/i;

/**
 * DOCX has no fixed pagination. Text is grouped into labelled sections at
 * Heading 1 / Title boundaries; numbers are section ordinals, never fake pages.
 */
export function extractDocx(data: Uint8Array, name: string, signal?: AbortSignal): {
  pages: OfficePage[]; warnings: string[];
} {
  const zip = readZipTextEntries(
    data,
    (part) => part === 'word/document.xml',
    name,
    signal,
  );
  const xml = zip.files.get('word/document.xml');
  if (!xml) {
    throw new ExtractionError('invalid', `${name} has no word/document.xml part.`, name);
  }
  const doc = parseXml(xml, name);
  const body = elementsByLocalName(doc, 'body')[0] ?? doc.documentElement;
  const paragraphs = elementsByLocalName(body, 'p');

  const pages: OfficePage[] = [];
  let currentLabel = 'Section 1';
  let currentLines: string[] = [];
  let hasHeading = false;

  const flush = () => {
    const text = currentLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (text) {
      pages.push({ number: pages.length + 1, label: currentLabel, text });
    }
    currentLines = [];
  };

  for (const paragraph of paragraphs) {
    const text = officeParagraphText(paragraph);
    if (!text) continue;
    const styleElement = elementsByLocalName(paragraph, 'pStyle')[0];
    const style = styleElement ? attr(styleElement, 'val') ?? '' : '';
    const outline = elementsByLocalName(paragraph, 'outlineLvl')[0];
    const isHeading = HEADING_STYLE.test(style) || (outline ? attr(outline, 'val') === '0' : false);
    if (isHeading) {
      flush();
      currentLabel = text.replace(/\s+/g, ' ').slice(0, 120);
      hasHeading = true;
      continue;
    }
    currentLines.push(text);
  }
  flush();

  if (pages.length === 0) {
    throw new ExtractionError('no-text', `${name} contains no readable text.`, name);
  }
  const warnings = [
    hasHeading
      ? 'DOCX has no fixed pages: text is grouped into sections at document headings.'
      : 'DOCX has no fixed pages: the whole document is one section.',
    ...zip.warnings,
  ];
  return { pages, warnings };
}
