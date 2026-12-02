import type { AnswerResult, Question } from '../types';
import { normalizeQuestionText, questionKeywords } from './questions';

function normalizeExactCheck(value:string):string {return /[=+\-−×÷*/^²³]|\d[.,]\d/.test(value)?value.trim().toLowerCase().replace(/−/g,'-').replace(/\s+/g,''):normalizeQuestionText(value);}

const TRUE_WORDS = new Set(['t', 'true', 'yes', 'y', '1', 'correct']);
const FALSE_WORDS = new Set(['f', 'false', 'no', 'n', '0', 'incorrect']);

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function exactResult(
  correct: boolean,
  expected: string,
  wrongFeedback: string,
  rightFeedback: string,
): AnswerResult {
  return {
    correct,
    score: correct ? 1 : 0,
    feedback: correct ? rightFeedback : wrongFeedback,
    expected,
    method: 'exact',
  };
}

function keywordFeedback(score: number, matched: number, total: number): string {
  if (score === 1) {
    return `Keyword check passed: all ${total} key terms appear. This only checks key words, not meaning. Compare your answer with the example answer.`;
  }
  return `Keyword check: ${matched} of ${total} key terms appear. This cannot check meaning. Compare with the example answer and add any ideas you missed.`;
}

function checkShortAnswer(question: Question, answer: string): AnswerResult {
  const expected = question.answer;
  const response = normalizeQuestionText(answer);
  if (!response) {
    return {
      correct: false,
      score: 0,
      feedback: 'No answer was entered. Write a short answer, then compare it with the example answer.',
      expected,
      method: 'keyword',
    };
  }

  const keywords = questionKeywords(question);
  const total = keywords.length;
  const responseTokens = new Set(response.split(' '));
  const matched = keywords.filter((keyword) => responseTokens.has(normalizeQuestionText(keyword))).length;
  const score = total === 0 ? 0 : clampScore(matched / total);
  const correct = total > 0 && matched === total;

  return {
    correct,
    score,
    feedback: keywordFeedback(score, matched, total),
    expected,
    method: 'keyword',
  };
}

function checkMatching(question: Question, answer: string): AnswerResult {
  const expected = question.answer;
  const pairs = question.pairs ?? [];
  const malformed = (): AnswerResult => ({
    correct: false,
    score: 0,
    feedback:
      'Match every item on both sides, then check your answers.',
    expected,
    method: 'matching',
  });

  if (pairs.length === 0) return malformed();
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer);
  } catch {
    return malformed();
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return malformed();

  const mapping = parsed as Record<string, unknown>;
  const pairByLeft = new Map(pairs.map((pair) => [pair.left, pair.right]));
  const submittedKeys = Object.keys(mapping);
  if (submittedKeys.length !== pairs.length) return malformed();
  if (!submittedKeys.every((key) => pairByLeft.has(key))) return malformed();

  const mismatched: string[] = [];
  for (const pair of pairs) {
    const submitted = mapping[pair.left];
    if (typeof submitted !== 'string' || ![pair.right,...(pair.acceptedAnswers??[])].some(a=>normalizeExactCheck(submitted) === normalizeExactCheck(a))) {
      mismatched.push(pair.left);
    }
  }

  const matched = pairs.length - mismatched.length;
  const score = clampScore(matched / pairs.length);
  const correct = mismatched.length === 0;
  return {
    correct,
    score,
    feedback: correct
      ? `All ${pairs.length} pairs match your notes. Correct.`
      : `Not quite. Check these terms: ${mismatched.join(', ')}. ${matched} of ${pairs.length} pairs were right.`,
    expected,
    method: 'matching',
  };
}

function checkTrueFalse(question: Question, answer: string): AnswerResult {
  const expected = question.answer;
  const normalized = normalizeQuestionText(answer);
  if (!normalized) {
    return {
      correct: false,
      score: 0,
      feedback: 'Choose true or false, then submit your answer.',
      expected,
      method: 'exact',
    };
  }
  const isTrue = TRUE_WORDS.has(normalized);
  const isFalse = FALSE_WORDS.has(normalized);
  if (!isTrue && !isFalse) {
    return {
      correct: false,
      score: 0,
      feedback: 'Please choose true or false.',
      expected,
      method: 'exact',
    };
  }
  const said = isTrue ? 'true' : 'false';
  return exactResult(
    said === normalizeQuestionText(expected),
    expected,
    `Not quite. Your notes make this statement ${normalizeQuestionText(expected)}.`,
    'Correct—that matches your notes.',
  );
}

/**
 * Grade an answer without pretending to understand language. Exact formats use
 * normalized string comparison, matching uses pair coverage, and short answers
 * use an explicit keyword check that reports its own limitation.
 */
export function checkAnswer(question: Question, answer: string): AnswerResult {
  const expected = question.answer;
  const raw = typeof answer === 'string' ? answer : '';

  if(question.acceptedAnswers?.length){const correct=question.acceptedAnswers.some(a=>normalizeExactCheck(a)===normalizeExactCheck(raw));return exactResult(correct,question.answer,'Not quite. This does not match a meaning listed in your notes.','Correct—that is a meaning listed in your notes.');}
  if (question.type === 'matching') return checkMatching(question, raw);
  if (question.type === 'short-answer') return checkShortAnswer(question, raw);
  if (question.type === 'true-false') return checkTrueFalse(question, raw);

  const submitted = normalizeExactCheck(raw);
  if (!submitted) {
    return {
      correct: false,
      score: 0,
      feedback: 'No answer was entered. Choose or type an answer, then try again.',
      expected,
      method: 'exact',
    };
  }
  const correct = submitted === normalizeExactCheck(expected);
  return exactResult(
    correct,
    expected,
    'Not quite. Compare your answer with the answer shown and check your notes.',
    'Correct—that matches your notes.',
  );
}
