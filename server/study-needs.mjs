/**
 * Optional, private student study-needs setup (approved design 02).
 *
 * Three optional questions — subjects, what makes studying difficult and what
 * helps things click. Answers are self-described preferences, never a
 * diagnosis or a "learning style". They are visible only to the student who
 * saved them: no teacher, parent or admin route reads this collection.
 */
import {fail, now} from './utils.mjs';

export const STUDY_NEEDS_OPTIONS = Object.freeze({
  subjects: Object.freeze(['Math', 'Science', 'English', 'History', 'Languages', 'Something else']),
  difficulties: Object.freeze(['Knowing where to start', 'Remembering things', 'Understanding ideas', 'Using what I learned', 'Staying focused', 'Not sure yet']),
  starts: Object.freeze(['Short steps', 'Real examples', 'Practice questions', 'Flashcards', 'Talking it through', 'Let me explore'])
});
const STATUSES = new Set(['completed', 'skipped']);
const COLLECTION = 'studyNeeds';

function requireStudent(user) {
  if (user?.role !== 'student') throw fail(403, 'Study setup is an optional student feature.');
}

function pick(value, allowed, field) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > allowed.length) throw fail(400, `${field} must be a list of the offered choices.`);
  const out = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !allowed.includes(entry)) throw fail(400, `${field} contains a choice that is not offered.`);
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}

export function view(record) {
  if (!record) return null;
  return {subjects: record.subjects, difficulties: record.difficulties, starts: record.starts, status: record.status, updatedAt: record.updatedAt};
}

export function registerStudyNeeds(router) {
  const notice = 'Private to you. Teachers, parents and school staff cannot see these choices. They are preferences, not a diagnosis.';
  router.get('/api/me/study-needs', ({store, user}) => {
    requireStudent(user);
    return {item: view(store.get(COLLECTION, user.id)), options: STUDY_NEEDS_OPTIONS, notice};
  });
  router.put('/api/me/study-needs', ({store, user, body}) => {
    requireStudent(user);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, 'Send your choices as an object.');
    const extra = Object.keys(body).filter((k) => !['subjects', 'difficulties', 'starts', 'status'].includes(k));
    if (extra.length) throw fail(400, `Unexpected field: ${extra[0]}.`);
    const status = body.status ?? 'completed';
    if (!STATUSES.has(status)) throw fail(400, 'status must be completed or skipped.');
    const record = {
      id: user.id,
      userId: user.id,
      subjects: pick(body.subjects, STUDY_NEEDS_OPTIONS.subjects, 'subjects'),
      difficulties: pick(body.difficulties, STUDY_NEEDS_OPTIONS.difficulties, 'difficulties'),
      starts: pick(body.starts, STUDY_NEEDS_OPTIONS.starts, 'starts'),
      status,
      updatedAt: now()
    };
    if (status === 'skipped') { record.subjects = []; record.difficulties = []; record.starts = []; }
    store.put(COLLECTION, record);
    return {item: view(record), notice};
  });
  router.delete('/api/me/study-needs', ({store, user}) => {
    requireStudent(user);
    store.delete?.(COLLECTION, user.id);
    return {item: null, notice};
  });
}
