import test from 'node:test';
import assert from 'node:assert/strict';
import { startCommunity, account, rawRequest } from './test-harness.mjs';

test('a student saves, reloads, edits and skips private study-needs choices', async (t) => {
  const ctx = await startCommunity(t);
  const student = await account(ctx, 'needs.student', 'student', { verified: false });
  const first = await student.get('/api/me/study-needs');
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.item, null, 'nothing is stored before the student answers');
  assert.deepEqual(first.json.options.subjects.slice(0, 2), ['Math', 'Science']);
  assert.match(first.json.notice, /not a diagnosis/);

  const saved = await student.send('PUT', '/api/me/study-needs', { subjects: ['Math', 'Science', 'Math'], difficulties: ['Staying focused'], starts: [] });
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual(saved.json.item.subjects, ['Math', 'Science'], 'duplicates collapse');
  assert.equal(saved.json.item.status, 'completed');

  const reloaded = await student.get('/api/me/study-needs');
  assert.deepEqual(reloaded.json.item.difficulties, ['Staying focused']);

  const skipped = await student.send('PUT', '/api/me/study-needs', { status: 'skipped', subjects: ['Math'] });
  assert.equal(skipped.json.item.status, 'skipped');
  assert.deepEqual(skipped.json.item.subjects, [], 'skipping clears answers');

  const cleared = await student.send('DELETE', '/api/me/study-needs');
  assert.equal(cleared.status, 200);
  assert.equal((await student.get('/api/me/study-needs')).json.item, null);
});

test('choices are validated against the offered options', async (t) => {
  const ctx = await startCommunity(t);
  const student = await account(ctx, 'needs.validate', 'student');
  for (const body of [{ subjects: ['Astrology'] }, { subjects: 'Math' }, { status: 'done' }, { learningStyle: 'visual' }, { starts: [1] }]) {
    const res = await student.send('PUT', '/api/me/study-needs', body);
    assert.equal(res.status, 400, JSON.stringify(body));
  }
});

test('study needs are private: other roles cannot read or write them, and anonymous access is refused', async (t) => {
  const ctx = await startCommunity(t);
  const student = await account(ctx, 'needs.private', 'student');
  await student.send('PUT', '/api/me/study-needs', { subjects: ['History'] });
  for (const [name, role] of [['needs.teacher', 'teacher'], ['needs.parent', 'parent'], ['needs.admin', 'admin']]) {
    const other = await account(ctx, name, role);
    assert.equal((await other.get('/api/me/study-needs')).status, 403);
    assert.equal((await other.send('PUT', '/api/me/study-needs', { subjects: ['Math'] })).status, 403);
  }
  assert.equal((await rawRequest(ctx.base, '/api/me/study-needs')).status, 401);
  // Another student only ever sees their own (empty) record.
  const peer = await account(ctx, 'needs.peer', 'student');
  assert.equal((await peer.get('/api/me/study-needs')).json.item, null);
});
