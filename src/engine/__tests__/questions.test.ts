import { describe, expect, it } from 'vitest';
import { extractConcepts, generateQuestions } from '../index';
import type { Concept, QuizKind, Question } from '../../types';
import { bioDoc } from './fixtures';

const concepts = extractConcepts(bioDoc);
const kinds: QuizKind[] = ['multiple-choice', 'true-false', 'fill-blank', 'matching', 'short-answer'];

function pageTextFor(question: Question): string {
  return question.sourcePageIds
    .map((id) => bioDoc.pages.find((p) => p.id === id)?.text ?? '')
    .join(' ');
}

describe('generateQuestions', () => {
  it('produces deterministic, unique, source-linked questions for every type', () => {
    for (const kind of kinds) {
      const first = generateQuestions(concepts, kind, 4);
      const second = generateQuestions(concepts, kind, 4);
      expect(second).toEqual(first);
      expect(first.length).toBeGreaterThan(0);
      expect(first.length).toBeLessThanOrEqual(4);
      expect(new Set(first.map((q) => q.id)).size).toBe(first.length);
      for (const q of first) {
        expect(q.type).toBe(kind);
        expect(concepts.some((c) => c.id === q.conceptId)).toBe(true);
        expect(q.sourcePageIds.length).toBeGreaterThan(0);
        expect(q.prompt.length).toBeGreaterThan(10);
        expect(q.explanation.length).toBeGreaterThan(10);
      }
    }
  });

  it('builds multiple-choice options containing the answer plus source distractors', () => {
    const questions = generateQuestions(concepts, 'multiple-choice');
    expect(questions.length).toBeGreaterThan(0);
    for (const q of questions) {
      expect(q.options).toBeDefined();
      expect(q.options!.length).toBeGreaterThanOrEqual(2);
      expect(q.options!.length).toBeLessThanOrEqual(4);
      expect(new Set(q.options).size).toBe(q.options!.length);
      expect(q.options).toContain(q.answer);
      expect(q.prompt).toContain('Which');
      for (const option of q.options!) {
        expect(bioDoc.pages.map((p) => p.text).join(' ')).toContain(option);
      }
    }
  });

  it('uses exact source support for true statements and a source-contradicted number for false ones', () => {
    const questions = generateQuestions(concepts, 'true-false');
    const allText = bioDoc.pages.map((p) => p.text).join(' ');
    const answers = new Set(questions.map((q) => q.answer));

    expect(questions.length).toBeGreaterThan(0);
    expect(answers.has('true')).toBe(true);
    expect(answers.has('false')).toBe(true);
    const falses = questions.filter((q) => q.answer === 'false');
    expect(falses.length).toBeGreaterThan(0);

    for (const q of questions) {
      const statement = q.prompt.replace(/^.*?[“"](.+)[”"]\s*$/s, '$1');
      if (q.answer === 'true') {
        expect(allText.replace(/\s+/g, ' ')).toContain(statement.replace(/\s+/g, ' '));
        expect(q.explanation).toMatch(/Directly stated/);
      } else {
        expect(allText.replace(/\s+/g, ' ')).not.toContain(statement.replace(/\s+/g, ' '));
        expect(q.explanation).toMatch(/source says/i);
      }
      expect(pageTextFor(q).length).toBeGreaterThan(0);
    }
  });

  it('creates fill-blank prompts whose answer restores the source sentence', () => {
    const questions = generateQuestions(concepts, 'fill-blank');
    expect(questions.length).toBeGreaterThan(0);
    for (const q of questions) {
      expect(q.prompt).toContain('_____');
      expect(q.answer.length).toBeGreaterThanOrEqual(3);
      const original = q.explanation.match(/source sentence is: [“"](.+)[”"]/i)?.[1];
      expect(original).toBeDefined();
      expect(original!.replace('_____', q.answer)).not.toContain('_____');
      expect(bioDoc.pages.map((p) => p.text).join(' ')).toContain(q.answer);
    }
  });

  it('builds matching questions with grounded, unique pairs and a JSON mapping answer', () => {
    const questions = generateQuestions(concepts, 'matching');
    expect(questions.length).toBeGreaterThan(0);
    for (const q of questions) {
      expect(q.pairs).toBeDefined();
      expect(q.pairs!.length).toBeGreaterThanOrEqual(2);
      expect(new Set(q.pairs!.map((p) => p.left)).size).toBe(q.pairs!.length);
      for (const pair of q.pairs!) {
        const concept = concepts.find((c) => c.title === pair.left);
        expect(concept).toBeDefined();
        expect(pair.right).toBe(concept!.definition);
      }
      const parsed = JSON.parse(q.answer) as Record<string, string>;
      expect(Object.keys(parsed).sort()).toEqual(q.pairs!.map((p) => p.left).sort());
    }
  });

  it('builds short-answer model answers from the source and declares keyword-only grading', () => {
    const questions = generateQuestions(concepts, 'short-answer');
    expect(questions.length).toBeGreaterThan(0);
    for (const q of questions) {
      expect(q.options).toBeUndefined();
      expect(q.pairs).toBeUndefined();
      expect(q.answer.length).toBeGreaterThan(30);
      expect(q.explanation).toMatch(/keyword/i);
      expect(q.explanation).toMatch(/cannot judge|not a judgement|not a judgment/i);
      expect(q.prompt).toMatch(/in your own words/i);
    }
  });

  it('respects and clamps count, and returns nothing for zero or unavailable data', () => {
    expect(generateQuestions(concepts, 'multiple-choice', 0)).toEqual([]);
    expect(generateQuestions(concepts, 'multiple-choice', -5)).toEqual([]);
    expect(generateQuestions(concepts, 'multiple-choice', 999).length).toBeLessThanOrEqual(50);

    const single: Concept[] = [concepts[0]];
    expect(generateQuestions(single, 'matching')).toEqual([]);
    expect(generateQuestions([], 'short-answer', 5)).toEqual([]);
  });

  it('does not mutate the concepts it reads', () => {
    const snapshot = JSON.stringify(concepts);
    generateQuestions(concepts, 'multiple-choice', 5);
    generateQuestions(concepts, 'matching', 5);
    expect(JSON.stringify(concepts)).toBe(snapshot);
  });

  it('gives each quiz format its own stable ids', () => {
    const ids = kinds.flatMap((kind) => generateQuestions(concepts, kind, 1).map((q) => q.id));
    expect(new Set(ids).size).toBe(ids.length);
  });
});
