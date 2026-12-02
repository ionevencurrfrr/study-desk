import {extractWordPairs,parseWordPair} from './vocabulary';
import type { Concept, SourcePage, StudyDocument } from '../types';
import {
  capitalizeFirst,
  collapseWhitespace,
  contentTokens,
  isHeadingLine,
  normalizeKey,
  sentenceCaseTitle,
  splitSentences,
  startsWithPronoun,
  stripLeadingArticle,
  truncateWords,
  words,
} from './text';

export const MAX_CONCEPTS_PER_PAGE = 5;
export const MAX_CONCEPTS_PER_DOCUMENT = 40;
export const MAX_KEYWORDS = 6;

interface Candidate {
  concept: Omit<Concept, 'id'>;
  pageOrder: number;
  sentenceOrder: number;
}

const YEAR = /\b(1[0-9]{3}|20[0-9]{2})\b/;
const MONTH =
  /\b(January|February|March|April|May|June|July|August|September|October|November|December)\b/i;
const DATE_HINT =
  /\b(in|on|during|since|until|by)\s+(the\s+)?(\d{4}|(January|February|March|April|May|June|July|August|September|October|November|December))/i;
const FORMULA_LIKE = /[=→]|\b(formula|equation)\b/i;
const DEFINITION_VERB =
  /\s+(is|are|was|were|means|refers to|is defined as|are defined as|is called|are called|describes|describe)\s+/i;
const NON_TITLE_SUBJECTS = new Set([
  'it',
  'this',
  'that',
  'these',
  'those',
  'there',
  'they',
  'he',
  'she',
  'we',
  'you',
  'i',
  'here',
  'what',
  'which',
  'who',
  'note',
  'warning',
  'figure',
  'table',
  'source',
  'question',
  'answer',
  'summary',
]);
const GENERIC_SENTENCE_START =
  /^(note|warning|figure|table|source|see also|for example|for instance|however|therefore|thus|in summary)\b/i;

type Kind = Concept['kind'];

function definitionSubject(sentence: string): string | null {
  const verbIndex = sentence.search(DEFINITION_VERB);
  if (verbIndex < 3) return null;
  const subject = sentence.slice(0, verbIndex).trim().replace(/[,;]+$/, '');
  const subjectWords = words(subject);
  if (subjectWords.length < 1 || subjectWords.length > 6) return null;
  if (NON_TITLE_SUBJECTS.has(subjectWords[0].toLowerCase())) return null;
  if (!/[\p{L}]/u.test(subject)) return null;
  if (subject.length < 3 || subject.length > 70) return null;
  return sentenceCaseTitle(subject);
}

function colonSubject(sentence: string): string | null {
  const idx = sentence.indexOf(':');
  if (idx < 3 || idx > 70) return null;
  const subject = sentence.slice(0, idx).trim();
  if (NON_TITLE_SUBJECTS.has(words(subject)[0]?.toLowerCase() ?? '')) return null;
  if (sentence.length - idx < 20) return null;
  return sentenceCaseTitle(subject);
}

function formulaTitle(sentence: string, page: SourcePage): string {
  const equationWord = /\b(?:the\s+)?([\p{L}-]+(?:\s+[\p{L}-]+){0,2}\s+(?:equation|formula))\b/iu.exec(
    sentence,
  );
  if (equationWord) return sentenceCaseTitle(equationWord[1]);
  const lhs = sentence.split(/[=→]/)[0] ?? '';
  const lhsTitle = lhs
    .replace(/^.*\b(is|are|gives|yields|produces)\b/i, '')
    .replace(/[\d+()]/g, ' ')
    .trim();
  if (lhsTitle.length >= 4) return sentenceCaseTitle(truncateWords(lhsTitle, 4).replace(/…$/, ''));
  return `Formula (${page.label})`;
}

function subjectBeforeEventVerb(sentence: string): string | null {
  const match = /^([\p{L}.'’ -]{3,60}?)\s+(?:discovered|published|founded|signed|invented|born|died|began|ended|occurred|happened|released|launched|won|lost|wrote|built|created|introduced|developed)\b/iu.exec(
    sentence,
  );
  if (!match) return null;
  const candidate = sentenceCaseTitle(match[1]);
  if (!candidate || NON_TITLE_SUBJECTS.has(words(candidate)[0]?.toLowerCase() ?? '')) return null;
  return candidate;
}

/** Pick a grounded noun-ish phrase from the sentence, never a fabricated label. */
function keywordPhraseTitle(sentence: string): string {
  const rawWords = words(sentence.replace(/^[^A-Za-z0-9]+/, ''));
  const tokens = rawWords.map((w, index) => ({
    index,
    raw: w,
    clean: w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''),
  }));
  let best: { text: string; score: number; index: number } | null = null;
  for (let i = 0; i < tokens.length - 1; i += 1) {
    const a = tokens[i];
    const b = tokens[i + 1];
    if (!a.clean || !b.clean) continue;
    if (a.clean.length < 3 || b.clean.length < 3) continue;
    if (/^\d+$/.test(a.clean) || /^\d+$/.test(b.clean)) continue;
    const phrase = `${a.raw.replace(/[,;:]+$/, '')} ${b.raw.replace(/[.,;:]+$/, '')}`;
    if (startsWithPronoun(phrase)) continue;
    const score = Math.min(a.clean.length, b.clean.length) - i * 0.01;
    if (!best || score > best.score) best = { text: phrase, score, index: i };
  }
  if (best) return sentenceCaseTitle(best.text);
  const firstClause = sentence.split(/[,;]/)[0] ?? sentence;
  return sentenceCaseTitle(truncateWords(firstClause, 6));
}

function titleFor(sentence: string, kind: Kind, page: SourcePage): string {
  if (kind === 'formula') return formulaTitle(sentence, page);
  const definition = definitionSubject(sentence);
  if (definition) return definition;
  const colon = colonSubject(sentence);
  if (colon) return colon;
  if (kind === 'date') {
    const eventSubject = subjectBeforeEventVerb(sentence);
    if (eventSubject) return eventSubject;
    const year = YEAR.exec(sentence)?.[0];
    const before = year ? sentence.slice(0, sentence.indexOf(year)) : sentence;
    const phrase = keywordPhraseTitle(before.replace(/\b(in|on|during|by|since|until)\s*$/i, ''));
    if (phrase.length >= 4) return `${phrase.replace(/…$/, '')} (${year})`;
    return year ? `${year}` : 'Date';
  }
  return keywordPhraseTitle(sentence);
}

function keywordsFor(sentence: string, title: string, kind: Kind): string[] {
  const titleTokens = new Set(contentTokens(title));
  const seen = new Set<string>();
  const candidates: { word: string; score: number }[] = [];
  for (const raw of words(sentence)) {
    const clean = raw
      .toLowerCase()
      .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
      .replace(/['’]s$/, '');
    if (!clean || seen.has(clean) || clean.length < 3) continue;
    if (contentTokens(clean).length === 0 && !titleTokens.has(clean) && !/^\d{4}$/.test(clean)) continue;
    if (kind !== 'date' && /^\d+$/.test(clean)) continue;
    seen.add(clean);
    const base = titleTokens.has(clean) ? 3 : 0;
    candidates.push({ word: clean, score: base + Math.min(3, clean.length / 4) });
  }
  candidates.sort((a, b) => b.score - a.score || a.word.localeCompare(b.word));
  return candidates.slice(0, MAX_KEYWORDS).map((c) => c.word);
}

function importanceFor(kind: Kind, sentence: string, keywords: string[]): number {
  const base = kind === 'formula' ? 5 : kind === 'definition' ? 4 : kind === 'date' ? 3 : 2;
  const bonus = keywords.length >= 4 && sentence.length >= 90 ? 1 : 0;
  return Math.min(5, Math.max(1, base + bonus));
}

function classify(sentence: string): Kind | null {
  if (FORMULA_LIKE.test(sentence) && /\d/.test(sentence) && /[=→]/.test(sentence)) return 'formula';
  if (definitionSubject(sentence)) return 'definition';
  if (/\b(formula|equation)\b/i.test(sentence) && /\d/.test(sentence)) return 'formula';
  if (DATE_HINT.test(sentence) && (YEAR.test(sentence) || MONTH.test(sentence))) return 'date';
  if (YEAR.test(sentence) && /\b(born|died|founded|signed|discovered|invented|published|launched|began|ended)\b/i.test(sentence))
    return 'date';
  if (colonSubject(sentence)) return 'definition';
  return 'fact';
}

function eligible(sentence: string): boolean {
  if(parseWordPair(sentence))return false;
  if(sentence.length>=8&&words(sentence).length>=3&&definitionSubject(sentence)&&!isHeadingLine(sentence)&&!startsWithPronoun(sentence))return true;
  if (sentence.length < 35) return false;
  if (words(sentence).length < 6) return false;
  if (isHeadingLine(sentence)) return false;
  if (GENERIC_SENTENCE_START.test(sentence)) return false;
  if (/\.{4,}/.test(sentence)) return false;
  if (startsWithPronoun(sentence)) return false;
  if (contentTokens(sentence).length < 3) return false;
  return true;
}

function uniquePush(target: string[], values: string[]): void {
  for (const value of values) if (value && !target.includes(value)) target.push(value);
}

/**
 * Extractive concept extraction. Concepts are derived only from sentences that
 * actually occur on a source page; no facts or titles are synthesised.
 */
function extractProseConcepts(document: StudyDocument): Concept[] {
  const byTitle = new Map<string, Concept>();
  const ordered: Concept[] = [];
  const pageOrder = new Map(document.pages.map((page, index) => [page.id, index]));

  const pages = [...document.pages].sort((a, b) => a.number - b.number);
  for (const page of pages) {
    const candidates: Candidate[] = [];
    const sentences = splitSentences(page.text);
    sentences.forEach((sentence, sentenceOrder) => {
      if (!eligible(sentence)) return;
      const kind = classify(sentence);
      if (!kind) return;
      const title = collapseWhitespace(titleFor(sentence, kind, page));
      if (title.length < 3) return;
      const excerpt = collapseWhitespace(sentence);
      const definition = excerpt;
      const keywords = keywordsFor(excerpt, title, kind);
      candidates.push({
        concept: {
          documentId: document.id,
          subjectId: document.subjectId,
          title,
          definition,
          excerpt,
          keywords,
          sourcePageIds: [page.id],
          kind,
          importance: importanceFor(kind, excerpt, keywords),
        },
        pageOrder: pageOrder.get(page.id) ?? 0,
        sentenceOrder,
      });
    });

    candidates.sort(
      (a, b) =>
        b.concept.importance - a.concept.importance || a.sentenceOrder - b.sentenceOrder,
    );

    for (const candidate of candidates.slice(0, MAX_CONCEPTS_PER_PAGE)) {
      const key = normalizeKey(candidate.concept.title) || normalizeKey(candidate.concept.excerpt.slice(0, 60));
      const existing = byTitle.get(key);
      if (existing) {
        uniquePush(existing.sourcePageIds, candidate.concept.sourcePageIds);
        uniquePush(existing.keywords, candidate.concept.keywords);
        existing.importance = Math.max(existing.importance, candidate.concept.importance);
        continue;
      }
      const concept: Concept = {
        ...candidate.concept,
        id: `concept-${document.id}-${page.id}-${key.replace(/\s+/g, '-').slice(0, 32)}`,
      };
      byTitle.set(key, concept);
      ordered.push(concept);
      if (ordered.length >= MAX_CONCEPTS_PER_DOCUMENT) break;
    }
    if (ordered.length >= MAX_CONCEPTS_PER_DOCUMENT) break;
  }

  return ordered;
}

export function extractConcepts(document:StudyDocument):Concept[]{return [...extractWordPairs(document),...extractProseConcepts(document)];}

export function conceptTitle(concept: Concept): string {
  return capitalizeFirst(stripLeadingArticle(concept.title));
}
