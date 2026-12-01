import { ExtractionError, LIMITS } from './limits.ts';
import {
  attr, elementsByLocalName, officeParagraphText, parseXml, readZipTextEntries, resolvePartTarget,
} from './zip.ts';

export interface OfficePage { number: number; label: string; text: string }

interface Relationship { target: string; type: string }

function relationships(xml: string | undefined, label: string): Map<string, Relationship> {
  const map = new Map<string, Relationship>();
  if (!xml) return map;
  const doc = parseXml(xml, label);
  for (const rel of elementsByLocalName(doc, 'Relationship')) {
    const id = attr(rel, 'Id');
    const target = attr(rel, 'Target');
    if (id && target) map.set(id, { target, type: attr(rel, 'Type') ?? '' });
  }
  return map;
}

/** PPTX pages are real slides, numbered in presentation order (not filename order). */
export function extractPptx(data: Uint8Array, name: string, signal?: AbortSignal): {
  pages: OfficePage[]; warnings: string[];
} {
  const zip = readZipTextEntries(
    data,
    (part) =>
      part === 'ppt/presentation.xml' ||
      part === 'ppt/_rels/presentation.xml.rels' ||
      /^ppt\/slides\/slide\d+\.xml$/.test(part) ||
      /^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/.test(part) ||
      /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(part),
    name,
    signal,
  );
  const presentation = zip.files.get('ppt/presentation.xml');
  if (!presentation) {
    throw new ExtractionError('invalid', `${name} has no ppt/presentation.xml part.`, name);
  }
  const presDoc = parseXml(presentation, name);
  const rels = relationships(zip.files.get('ppt/_rels/presentation.xml.rels'), name);

  const ordered: string[] = [];
  for (const sldId of elementsByLocalName(presDoc, 'sldId')) {
    // The relationship id is namespaced (r:id); match by local name so any prefix works.
    const relId = sldId.getAttribute('r:id')
      ?? Array.from(sldId.attributes).find((a) => a.localName === 'id' && a.name !== 'id')?.value;
    const target = relId ? rels.get(relId)?.target : undefined;
    if (target) ordered.push(resolvePartTarget('ppt', target));
  }
  if (ordered.length === 0) {
    // Fallback for producers that omit relationships: numeric part order.
    ordered.push(
      ...Array.from(zip.files.keys())
        .filter((part) => /^ppt\/slides\/slide\d+\.xml$/.test(part))
        .sort((a, b) => Number(a.match(/(\d+)/)?.[1]) - Number(b.match(/(\d+)/)?.[1])),
    );
  }
  if (ordered.length > LIMITS.maxPdfPages) {
    throw new ExtractionError('too-large', `${name} has more than ${LIMITS.maxPdfPages} slides.`, name);
  }

  const pages: OfficePage[] = [];
  let notesIncluded = false;
  for (const [index, part] of ordered.entries()) {
    const xml = zip.files.get(part);
    if (!xml) continue;
    const doc = parseXml(xml, name);
    const bodyTexts: string[] = [];
    let title = '';
    for (const shape of elementsByLocalName(doc, 'sp')) {
      const txBody = elementsByLocalName(shape, 'txBody')[0];
      if (!txBody) continue;
      const paragraphs = elementsByLocalName(txBody, 'p')
        .map(officeParagraphText)
        .filter(Boolean);
      if (paragraphs.length === 0) continue;
      const placeholder = elementsByLocalName(shape, 'ph')[0];
      const type = placeholder ? attr(placeholder, 'type') : undefined;
      if (!title && (type === 'title' || type === 'ctrTitle')) title = paragraphs.join(' ');
      bodyTexts.push(paragraphs.join('\n'));
    }
    let text = bodyTexts.join('\n\n').trim();
    if (!text) continue;

    const slideNumber = index + 1;
    const relsPart = `ppt/slides/_rels/${part.split('/').pop()}.rels`;
    const slideRels = relationships(zip.files.get(relsPart), name);
    for (const rel of slideRels.values()) {
      if (!/\/notesSlide$/.test(rel.type)) continue;
      const notesPart = resolvePartTarget('ppt/slides', rel.target);
      const notesXml = zip.files.get(notesPart);
      if (!notesXml) continue;
      const notesDoc = parseXml(notesXml, name);
      const noteText = elementsByLocalName(notesDoc, 'p')
        .map(officeParagraphText)
        .filter(Boolean)
        .join('\n')
        .trim();
      if (noteText) {
        text += `\n\nSpeaker notes:\n${noteText}`;
        notesIncluded = true;
      }
    }
    pages.push({
      number: slideNumber,
      label: title ? `Slide ${slideNumber} — ${title.slice(0, 80)}` : `Slide ${slideNumber}`,
      text,
    });
  }

  if (pages.length === 0) {
    throw new ExtractionError('no-text', `${name} contains no readable slide text.`, name);
  }
  const warnings = [...zip.warnings];
  if (notesIncluded) warnings.push('Speaker notes are included in the slide text.');
  return { pages, warnings };
}
