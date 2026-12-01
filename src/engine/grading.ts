import type { AnswerResult, Question } from '../types';
import { normalizeQuestionText, questionKeywords } from './questions';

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
    return `Keyword check passed: all ${total} key terms appear. This is only a keyword check — it cannot judge whether your explanation is correct. Compare with the model answer.`;
  }
  return `Keyword check: ${matched} of ${total} key terms appear. This cannot judge meaning or wording — compare with the model answer and add the missing ideas.`;
}

function checkShortAnswer(question: Question, answer: string): AnswerResult {
  const expected = question.answer;
  const response = normalizeQuestionText(answer);
  if (!response) {
    return {
      correct: false,
      score: 0,
      feedback: 'No answer was entered. Write a short explanation, then compare it with the model answer.',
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
      'That answer could not be read as a complete matching. Match every item on both sides, then submit the full mapping.',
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
    if (typeof submitted !== 'string' || normalizeQuestionText(submitted) !== normalizeQuestionText(pair.right)) {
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
      ? `All ${pairs.length} pairs match the source. Correct.`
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
      feedback: 'Please answer true or false — that response is ambiguous.',
      expected,
      method: 'exact',
    };
  }
  const said = isTrue ? 'true' : 'false';
  return exactResult(
    said === normalizeQuestionText(expected),
    expected,
    `Not quite. The source makes this statement ${normalizeQuestionText(expected)}.`,
    'Correct — that matches the source.',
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

  if (question.type === 'matching') return checkMatching(question, raw);
  if (question.type === 'short-answer') return checkShortAnswer(question, raw);
  if (question.type === 'true-false') return checkTrueFalse(question, raw);

  const submitted = normalizeQuestionText(raw);
  if (!submitted) {
    return {
      correct: false,
      score: 0,
      feedback: 'No answer was entered. Choose or type an answer, then try again.',
      expected,
      method: 'exact',
    };
  }
  const correct = submitted === normalizeQuestionText(expected);
  return exactResult(
    correct,
    expected,
    'Not quite. Compare your answer with the expected one and review the source sentence.',
    'Correct — that matches the source.',
  );
}
