import { describe, expect, it } from 'vitest';
import { extractConcepts } from '../index';
import { bioDoc, litDoc } from './fixtures';
import type { StudyDocument } from '../../types';

describe('extractConcepts', () => {
  it('extracts definition concepts with source pages, excerpts and keywords', () => {
    const concepts = extractConcepts(bioDoc);
    const photo = concepts.find((c) => /photosynthesis/i.test(c.title));

    expect(photo).toBeDefined();
    expect(photo!.kind).toBe('definition');
    expect(photo!.definition).toContain('green plants convert light energy');
    expect(photo!.excerpt).toContain('Photosynthesis is the process');
    expect(photo!.sourcePageIds).toEqual(['bio-p1']);
    expect(photo!.documentId).toBe('doc-bio');
    expect(photo!.subjectId).toBe('sub-bio');
    expect(photo!.keywords.join(' ')).toMatch(/photosynthesis|light|plants/i);
    expect(photo!.importance).toBeGreaterThanOrEqual(3);
    expect(photo!.importance).toBeLessThanOrEqual(5);
  });

  it('recognises formula and date concepts using actual source text only', () => {
    const concepts = extractConcepts(bioDoc);
    const formula = concepts.find((c) => c.kind === 'formula');
    const date = concepts.find((c) => c.kind === 'date');

    expect(formula).toBeDefined();
    expect(formula!.excerpt).toContain('6CO2 + 6H2O');
    expect(formula!.sourcePageIds).toEqual(['bio-p1']);

    expect(date).toBeDefined();
    expect(date!.excerpt).toContain('1779');
    expect(date!.definition).toContain('1779');
    expect(date!.sourcePageIds).toContain('bio-p3');
  });

  it('does not invent facts, titles or page ids outside the document', () => {
    const concepts = extractConcepts(bioDoc);
    const pageIds = new Set(bioDoc.pages.map((p) => p.id));
    const allText = bioDoc.pages.map((p) => p.text).join(' ').toLowerCase();

    expect(concepts.length).toBeGreaterThan(0);
    for (const concept of concepts) {
      expect(pageIds.has(concept.sourcePageIds[0])).toBe(true);
      expect(allText).toContain(concept.definition.toLowerCase().replace(/…$/, '').slice(0, 40));
      expect(concept.title.length).toBeGreaterThan(2);
      expect(concept.title).not.toMatch(/undefined|null/i);
    }
  });

  it('deduplicates repeated titles and merges their page evidence', () => {
    const repeated: StudyDocument = {
      ...bioDoc,
      id: 'doc-dup',
      name: 'Repeated notes',
      pages: [
        { ...bioDoc.pages[0], id: 'dup-p1', documentId: 'doc-dup' },
        { ...bioDoc.pages[0], id: 'dup-p2', documentId: 'doc-dup', number: 2 },
      ],
    };
    const concepts = extractConcepts(repeated);
    const photo = concepts.filter((c) => /^photosynthesis$/i.test(c.title));

    expect(photo).toHaveLength(1);
    expect(photo[0].sourcePageIds).toEqual(['dup-p1', 'dup-p2']);
  });

  it('is deterministic and does not mutate its input', () => {
    const before = JSON.stringify(bioDoc);
    const first = extractConcepts(bioDoc);
    const second = extractConcepts(bioDoc);

    expect(second).toEqual(first);
    expect(JSON.stringify(bioDoc)).toBe(before);
  });

  it('bounds concept count on very large pages', () => {
    const sentences = Array.from(
      { length: 200 },
      (_, i) => `Concept number${i} is a distinct idea about topic${i} and its use in practice.`,
    ).join(' ');
    const huge: StudyDocument = {
      ...bioDoc,
      id: 'doc-huge',
      pages: [{ ...bioDoc.pages[0], id: 'huge-p1', text: sentences, documentId: 'doc-huge' }],
    };
    const concepts = extractConcepts(huge);

    expect(concepts.length).toBeGreaterThan(0);
    expect(concepts.length).toBeLessThanOrEqual(40);
    expect(new Set(concepts.map((c) => c.id)).size).toBe(concepts.length);
  });

  it('returns no concepts for empty or blank documents', () => {
    const empty: StudyDocument = { ...bioDoc, id: 'doc-empty', pages: [] };
    const blank: StudyDocument = {
      ...bioDoc,
      id: 'doc-blank',
      pages: [{ ...bioDoc.pages[0], id: 'blank-p1', text: '   \n  ', documentId: 'doc-blank' }],
    };
    expect(extractConcepts(empty)).toEqual([]);
    expect(extractConcepts(blank)).toEqual([]);
  });

  it('ignores dangling pronoun facts and keeps narrative text usable', () => {
    const concepts = extractConcepts(litDoc);
    expect(concepts.length).toBeGreaterThan(0);
    expect(concepts.every((c) => !/^(He|She|It|They) /i.test(c.excerpt))).toBe(true);
    expect(concepts.every((c) => c.sourcePageIds.length >= 1)).toBe(true);
  });
});
