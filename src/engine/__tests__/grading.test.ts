import { describe, expect, it } from 'vitest';
import { checkAnswer, extractConcepts, generateQuestions } from '../index';
import type { Question } from '../../types';
import { bioDoc } from './fixtures';

const concepts = extractConcepts(bioDoc);
const allQuestions = [
  ...generateQuestions(concepts, 'multiple-choice'),
  ...generateQuestions(concepts, 'true-false'),
  ...generateQuestions(concepts, 'fill-blank'),
  ...generateQuestions(concepts, 'matching'),
  ...generateQuestions(concepts, 'short-answer'),
];

function q(type: Question['type']): Question {
  const found = allQuestions.find((question) => question.type === type);
  if (!found) throw new Error(`missing ${type}`);
  return found;
}

describe('checkAnswer', () => {
  it('does not erase minus signs or math operators when checking exact answers',()=>{const question={...q('fill-blank'),answer:'-5'};expect(checkAnswer(question,'5').correct).toBe(false);expect(checkAnswer(question,'- 5').correct).toBe(true);expect(checkAnswer({...question,answer:'x + y'},'x - y').correct).toBe(false);});

  it('grades multiple-choice exactly and case-insensitively, without shaming', () => {
    const question = q('multiple-choice');
    const right = checkAnswer(question, `  ${question.answer.toUpperCase()} `);
    const wrong = checkAnswer(question, question.options!.find((o) => o !== question.answer)!);

    expect(right).toMatchObject({ correct: true, score: 1, method: 'exact', expected: question.answer });
    expect(right.feedback).toMatch(/Correct/);
    expect(wrong.correct).toBe(false);
    expect(wrong.score).toBe(0);
    expect(wrong.expected).toBe(question.answer);
    expect(wrong.feedback).toMatch(/Not quite/);
    expect(wrong.feedback.toLowerCase()).not.toMatch(/stupid|failed|hopeless/);
  });

  it('grades true/false synonyms and rejects ambiguous answers', () => {
    const question = q('true-false');
    const truthy = checkAnswer(question, question.answer === 'true' ? ' T ' : 'FALSE');
    const invalid = checkAnswer(question, 'maybe');

    expect(truthy.correct).toBe(true);
    expect(truthy.method).toBe('exact');
    expect(invalid.correct).toBe(false);
    expect(invalid.score).toBe(0);
    expect(invalid.feedback).toMatch(/true.*false/i);
    expect(invalid.expected).toBe(question.answer);
  });

  it('grades fill-blank ignoring case and punctuation', () => {
    const question = q('fill-blank');
    const right = checkAnswer(question, `${question.answer.toLowerCase()}.`);
    const wrong = checkAnswer(question, 'unrelated');

    expect(right.correct).toBe(true);
    expect(right.method).toBe('exact');
    expect(wrong.correct).toBe(false);
    expect(wrong.expected).toBe(question.answer);
  });

  it('grades matching JSON partially and reports mismatched pairs', () => {
    const question = q('matching');
    const full = JSON.parse(question.answer) as Record<string, string>;
    const perfect = checkAnswer(question, JSON.stringify(full));
    expect(perfect.correct).toBe(true);
    expect(perfect.score).toBe(1);
    expect(perfect.method).toBe('matching');

    const keys = Object.keys(full);
    const partial = { ...full };
    partial[keys[0]] = question.pairs!.find((p) => p.left === keys[0])!.right + ' (extra words)';
    const graded = checkAnswer(question, JSON.stringify(partial));
    expect(graded.correct).toBe(false);
    expect(graded.score).toBeCloseTo((keys.length - 1) / keys.length, 2);
    expect(graded.feedback).toContain(keys[0]);
    expect(graded.expected).toBe(question.answer);
  });

  it('rejects malformed matching answers without throwing', () => {
    const question = q('matching');
    for (const answer of ['', 'not json', '[]', '{"only":"one"}', 'null']) {
      const result = checkAnswer(question, answer);
      expect(result.correct).toBe(false);
      expect(result.score).toBe(0);
      expect(result.method).toBe('matching');
      expect(result.feedback.length).toBeGreaterThan(10);
    }
  });

  it('grades short answers by keyword coverage and declares the limitation', () => {
    const question = q('short-answer');
    const perfect = checkAnswer(question, question.answer);
    const empty = checkAnswer(question, '   ');
    const partial = checkAnswer(question, question.answer.split(' ').slice(0, 4).join(' '));

    expect(perfect.correct).toBe(true);
    expect(perfect.score).toBe(1);
    expect(perfect.method).toBe('keyword');
    expect(perfect.feedback).toMatch(/keyword/i);
    expect(perfect.feedback).toMatch(/only checks key words, not meaning/i);

    expect(empty.correct).toBe(false);
    expect(empty.score).toBe(0);
    expect(empty.feedback).toMatch(/no answer/i);

    expect(partial.score).toBeGreaterThanOrEqual(0);
    expect(partial.score).toBeLessThanOrEqual(1);
    expect(partial.feedback).toMatch(/example answer/i);
  });

  it('never claims AI understanding and never mutates the question', () => {
    const question = q('short-answer');
    const snapshot = JSON.stringify(question);
    const result = checkAnswer(question, 'Plants use light energy.');
    expect(result.feedback.toLowerCase()).not.toContain('i understand');
    expect(result.feedback.toLowerCase()).not.toContain('ai graded');
    expect(JSON.stringify(question)).toBe(snapshot);
  });

  it('returns a bounded score for every generated question', () => {
    for (const question of allQuestions) {
      const result = checkAnswer(question, question.type === 'matching' ? question.answer : '');
      expect(result.score).toBeGreaterThanOrEqual(0);
      expect(result.score).toBeLessThanOrEqual(1);
      expect(typeof result.correct).toBe('boolean');
      expect(typeof result.feedback).toBe('string');
      expect(typeof result.expected).toBe('string');
    }
  });
});
