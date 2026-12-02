import {isWordPair,wordQuestion,meaningChoices} from './vocabulary';
import type { Concept, Question, QuizKind } from '../types';
import { clampInt, collapseWhitespace, contentTokens, stableId } from './text';

export const DEFAULT_QUESTION_COUNT = 8;
export const MAX_QUESTIONS = 50;
export const MAX_OPTIONS = 4;
export const MAX_MATCHING_PAIRS = 4;

interface RankedConcept {
  concept: Concept;
  order: number;
}

const QUOTE_MARKS = /[“”"]/;
const YEAR = /\b(1[0-9]{3}|20[0-9]{2})\b/;

/** Stable ordering: higher importance first, then the order the concepts arrived in. */
function rankConcepts(concepts: Concept[]): RankedConcept[] {
  return concepts
    .map((concept, order) => ({ concept, order }))
    .sort((a, b) => b.concept.importance - a.concept.importance || a.order - b.order);
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function usableStatement(text: string): boolean {
  return text.length > 20 && !QUOTE_MARKS.test(text);
}

/** Replace the year in a grounded sentence with a different year, never inventing a fact. */
function contradictedYear(sentence: string): { statement: string; original: string } | null {
  const match = YEAR.exec(sentence);
  if (!match) return null;
  const original = match[0];
  const shifted = String(Number(original) + 97);
  if (shifted === original) return null;
  const statement = sentence.slice(0, match.index) + shifted + sentence.slice(match.index + original.length);
  if (statement === sentence || statement.length < 20) return null;
  return { statement, original };
}

function keywordsIn(sentence: string, keywords: string[]): string[] {
  const out: string[] = [];
  for (const keyword of keywords) {
    if (keyword.length < 3) continue;
    const pattern = new RegExp(`\\b${keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi');
    const matches = sentence.match(pattern) ?? [];
    if (matches.length === 1) out.push(keyword);
  }
  return out;
}

function fillBlankQuestion(concept: Concept, order: number): Question | null {
  const sentence = concept.excerpt;
  if (!sentence || QUOTE_MARKS.test(sentence) || !sentence.includes(' ')) return null;
  const candidates = keywordsIn(sentence, concept.keywords).filter((keyword) => keyword.length >= 3);
  if (candidates.length === 0) return null;
  const target = candidates[0];
  const pattern = new RegExp(`\\b${target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
  const match = pattern.exec(sentence);
  if (!match) return null;
  const answer = match[0];
  if (answer.length < 3) return null;
  const template = `${sentence.slice(0, match.index)}_____${sentence.slice(match.index + answer.length)}`;
  if (template === sentence || template.includes('_____' + '_')) return null;

  return {
    id: stableId('q-fill', `${concept.id}|${order}`),
    conceptId: concept.id,
    type: 'fill-blank',
    prompt: `Fill in the missing word: “${template}”`,
    answer,
    explanation: `The source sentence is: “${template}”. The missing word is ${answer}.`,
    sourcePageIds: [...concept.sourcePageIds],
  };
}

function multipleChoiceQuestion(
  concept: Concept,
  pool: Concept[],
  order: number,
): Question | null {
  const answer = concept.definition.trim();
  if (!answer || QUOTE_MARKS.test(answer)) return null;
  const distractors = uniqueStrings(
    pool
      .filter((other) => other.id !== concept.id)
      .map((other) => other.definition.trim())
      .filter((definition) => definition && definition !== answer && !QUOTE_MARKS.test(definition)),
  ).slice(0, MAX_OPTIONS - 1);
  if (distractors.length < 1) return null;
  const options = uniqueStrings([answer, ...distractors]).slice(0, MAX_OPTIONS);
  if (options.length < 2 || !options.includes(answer)) return null;

  return {
    id: stableId('q-mc', `${concept.id}|${order}`),
    conceptId: concept.id,
    type: 'multiple-choice',
    prompt: `Which statement best describes ${concept.title}?`,
    answer,
    options,
    explanation: `The source describes ${concept.title} as: “${concept.excerpt}”`,
    sourcePageIds: [...concept.sourcePageIds],
  };
}

function trueFalseQuestions(ranked: RankedConcept[]): Question[] {
  const truths: Question[] = [];
  const falses: Question[] = [];

  ranked.forEach(({ concept, order }) => {
    if (usableStatement(concept.excerpt)) {
      truths.push({
        id: stableId('q-tf-true', `${concept.id}|${order}`),
        conceptId: concept.id,
        type: 'true-false',
        prompt: `True or false: “${concept.excerpt}”`,
        answer: 'true',
        explanation: `Directly stated in the source: “${concept.excerpt}”`,
        sourcePageIds: [...concept.sourcePageIds],
      });
    }
    const contradicted = contradictedYear(concept.excerpt);
    if (contradicted) {
      falses.push({
        id: stableId('q-tf-false', `${concept.id}|${order}`),
        conceptId: concept.id,
        type: 'true-false',
        prompt: `True or false: “${contradicted.statement}”`,
        answer: 'false',
        explanation: `This statement is false. The source says “${concept.excerpt}”`,
        sourcePageIds: [...concept.sourcePageIds],
      });
    }
  });

  // Keep the first two questions split across both answers, then fill deterministically.
  const interleaved: Question[] = [];
  if (truths[0]) interleaved.push(truths[0]);
  if (falses[0]) interleaved.push(falses[0]);
  interleaved.push(...truths.slice(1), ...falses.slice(1));
  return interleaved;
}

function matchingQuestions(ranked: RankedConcept[]): Question[] {
  const pairsPool = ranked
    .map(({ concept }) => concept)
    .filter((concept) => concept.title.trim() && concept.definition.trim() && !QUOTE_MARKS.test(concept.title));
  const uniqueByTitle = new Map<string, Concept>();
  for (const concept of pairsPool) {
    if (!uniqueByTitle.has(concept.title)) uniqueByTitle.set(concept.title, concept);
  }
  const ordered = [...uniqueByTitle.values()];
  if (ordered.length < 2) return [];

  const questions: Question[] = [];
  for (let start = 0; start < ordered.length; start += MAX_MATCHING_PAIRS) {
    const chunk = ordered.slice(start, start + MAX_MATCHING_PAIRS);
    if (chunk.length < 2) break;
    const pairs = chunk.map((concept) => ({ left: concept.title, right: concept.definition,...(isWordPair(concept)?{acceptedAnswers:meaningChoices(concept.definition)}:{}) }));
    const mapping: Record<string, string> = {};
    for (const pair of pairs) mapping[pair.left] = pair.right;
    const sourcePageIds = [...new Set(chunk.flatMap((concept) => concept.sourcePageIds))];
    questions.push({
      id: stableId('q-matching', chunk.map((concept) => concept.id).join('|')),
      conceptId: chunk[0].id,
      type: 'matching',
      prompt: 'Match each term to its definition from the source.',
      answer: JSON.stringify(mapping),
      pairs,
      explanation:
        'Every pair comes from the source: each term is matched to the sentence that defines or describes it.',
      sourcePageIds,
    });
  }
  return questions;
}

function shortAnswerQuestion(concept: Concept, order: number): Question | null {
  const answer = concept.definition.trim();
  if (answer.length < 3) return null;
  return {
    id: stableId('q-short', `${concept.id}|${order}`),
    conceptId: concept.id,
    type: 'short-answer',
    prompt: `Explain ${concept.title} in your own words.`,
    answer,
    explanation:
      'Graded by keyword coverage only: this is a keyword check and cannot judge whether your explanation is correct. Compare your answer with the model answer.',
    sourcePageIds: [...concept.sourcePageIds],
  };
}

/**
 * Build deterministic quiz questions from extracted concepts. Every prompt,
 * option and answer is grounded in the concept text; nothing is looked up or
 * invented, and the same input always produces the same question ids.
 */
export function generateQuestions(concepts: Concept[], kind: QuizKind, count?: number): Question[] {
  const source = Array.isArray(concepts) ? concepts.filter((concept) => concept && concept.id) : [];
  if (source.length === 0) return [];
  const requested = count === undefined ? DEFAULT_QUESTION_COUNT : count;
  const limit = clampInt(requested, 0, MAX_QUESTIONS, DEFAULT_QUESTION_COUNT);
  if (limit === 0) return [];

  const ranked = rankConcepts(source);
  const pool = ranked.map(({ concept }) => concept);
  const questions: Question[] = [];

  if (kind === 'matching') {
    return matchingQuestions(ranked).slice(0, limit);
  }

  if (kind === 'true-false') {
    return [...ranked.filter(x=>isWordPair(x.concept)).map(({concept,order})=>wordQuestion(concept,pool,kind,order)!),...trueFalseQuestions(ranked.filter(x=>!isWordPair(x.concept)))].slice(0,limit);
  }

  ranked.forEach(({ concept, order }) => {
    if (questions.length >= limit) return;
    if(isWordPair(concept)){const vocabulary=wordQuestion(concept,pool,kind,order);if(vocabulary)questions.push(vocabulary);return;}
    let question: Question | null = null;
    if (kind === 'multiple-choice') question = multipleChoiceQuestion(concept, pool, order)??fillBlankQuestion(concept,order)??shortAnswerQuestion(concept,order);
    else if (kind === 'fill-blank') question = fillBlankQuestion(concept, order);
    else if (kind === 'short-answer') question = shortAnswerQuestion(concept, order);
    if (question) questions.push(question);
  });

  return questions.slice(0, limit);
}

export function questionKeywords(question: Question): string[] {
  return uniqueStrings(contentTokens(question.answer)).filter((token) => token.length >= 3);
}

export function normalizeQuestionText(value: string): string {
  return collapseWhitespace(value)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
