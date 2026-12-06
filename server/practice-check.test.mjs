import test from 'node:test';
import assert from 'node:assert/strict';
import { startCommunity, account } from './test-harness.mjs';

async function setup(t) {
  const ctx = await startCommunity(t);
  const student = await account(ctx, 'quiz.student', 'student');
  const set = (await student.send('POST', '/api/sets', { title: 'Cells', subject: 'Biology', cards: [
    { prompt: 'Diffusion', answer: 'high to low concentration' },
    { prompt: 'Osmosis', answer: 'water across a membrane' },
    { prompt: 'Active transport', answer: 'uses energy' }
  ] })).json.item;
  const start = await student.send('POST', `/api/sets/${set.id}/practice`, { mode: 'quiz', count: 3 });
  assert.equal(start.status, 200, start.text);
  return { ctx, student, set, attempt: start.json.item };
}

test('checking one question returns its key, and the first checked answer is final through submit', async (t) => {
  const { student, attempt } = await setup(t);
  assert.ok(attempt.questions.every((q) => !('answer' in q)), 'start never leaks keys');
  const [q1, q2, q3] = attempt.questions;
  const wrong = await student.send('POST', `/api/practice/${attempt.attemptId}/check`, { questionId: q1.id, answer: 'nonsense' });
  assert.equal(wrong.status, 200, wrong.text);
  assert.equal(wrong.json.item.correct, false);
  assert.ok(wrong.json.item.correctAnswer.length > 0);
  const again = await student.send('POST', `/api/practice/${attempt.attemptId}/check`, { questionId: q1.id, answer: 'nonsense' });
  assert.equal(again.status, 200, 'repeating the same check is idempotent');
  const change = await student.send('POST', `/api/practice/${attempt.attemptId}/check`, { questionId: q1.id, answer: wrong.json.item.correctAnswer });
  assert.equal(change.status, 409, 'cannot change an answer after seeing the key');
  const hint = await student.send('POST', `/api/practice/${attempt.attemptId}/hint`, { questionId: q2.id });
  assert.match(hint.json.item.hint, /Starts with/);
  const right = await student.send('POST', `/api/practice/${attempt.attemptId}/check`, { questionId: q2.id, answer: (await (async () => {
    // derive the correct answer without the key: use the matching card text
    const map = { Diffusion: 'high to low concentration', Osmosis: 'water across a membrane', 'Active transport': 'uses energy' };
    return map[q2.prompt];
  })()) });
  assert.equal(right.json.item.correct, true);
  // Submit tries to sneak a corrected answer for q1; the checked answer wins.
  const submit = await student.send('POST', `/api/practice/${attempt.attemptId}/submit`, { answers: { [q1.id]: wrong.json.item.correctAnswer, [q2.id]: 'x', [q3.id]: 'uses energy' } });
  assert.equal(submit.status, 200, submit.text);
  const row1 = submit.json.item.results.find((r) => r.questionId === q1.id);
  assert.equal(row1.correct, false);
  assert.equal(row1.yourAnswer, 'nonsense');
  assert.equal(submit.json.item.results.find((r) => r.questionId === q2.id).correct, true);
  assert.equal(submit.json.item.hintsUsed, 1);
  assert.equal((await student.send('POST', `/api/practice/${attempt.attemptId}/check`, { questionId: q3.id, answer: 'y' })).status, 409, 'completed attempts are closed');
});

test('other users cannot check or hint an attempt, and bad input is refused', async (t) => {
  const { ctx, student, attempt } = await setup(t);
  const other = await account(ctx, 'quiz.other', 'student');
  const q = attempt.questions[0];
  assert.equal((await other.send('POST', `/api/practice/${attempt.attemptId}/check`, { questionId: q.id, answer: 'a' })).status, 403);
  assert.equal((await other.send('POST', `/api/practice/${attempt.attemptId}/hint`, { questionId: q.id })).status, 403);
  assert.equal((await student.send('POST', `/api/practice/${attempt.attemptId}/check`, { questionId: 'nope', answer: 'a' })).status, 404);
  assert.equal((await student.send('POST', `/api/practice/${attempt.attemptId}/check`, { questionId: q.id, answer: '  ' })).status, 400);
  assert.equal((await student.send('POST', '/api/practice/missing/check', { questionId: q.id, answer: 'a' })).status, 404);
});
