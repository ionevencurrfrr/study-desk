/**
 * Private student schedule onboarding.
 *
 * A confirmed class list belongs to exactly one authenticated student account.
 * It is deliberately separate from `/api/schedule` (approved classroom
 * membership) and never creates classroom membership, grades or attendance.
 * Only the student's confirmed fields are stored: no image, OCR text or
 * caller-supplied identity.
 */
import { fail, now, oneOf, str } from './utils.mjs';

export const PERSONAL_SCHEDULE_TYPE = 'personalSchedules';
export const SCHEDULE_STATUSES = Object.freeze(['new', 'skipped', 'saved']);
export const LUNCH_OPTIONS = Object.freeze(['unknown', 'first', 'second']);
export const SOURCE_OPTIONS = Object.freeze(['manual', 'screenshot']);

const NEW_ITEM = Object.freeze({
  status: 'new',
  slots: Object.freeze([]),
  lunch: 'unknown',
  source: null,
  updatedAt: null
});

function requireStudent(user) {
  if (!user || user.role !== 'student') {
    throw fail(403, 'A student account is required.');
  }
  return user;
}

function assertExactKeys(value, required, optional, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw fail(400, `${label} must be an object.`);
  }
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw fail(400, `Unknown ${label} field: ${key}.`);
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) throw fail(400, `${label} field is required: ${key}.`);
  }
}

function optionalText(value, max, label) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw fail(400, `${label} must be text.`);
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > max) throw fail(400, `${label} must be at most ${max} characters.`);
  return trimmed;
}

/** Zero to eight unique periods; an empty list still requires explicit review. */
export function validateSlots(value) {
  if (!Array.isArray(value)) throw fail(400, 'slots must be an array.');
  if (value.length > 8) throw fail(400, 'slots must contain at most 8 rows.');
  const seen = new Set();
  const slots = value.map((slot, index) => {
    assertExactKeys(slot, ['period', 'title'], ['teacher', 'room'], `slots[${index}]`);
    if (!Number.isInteger(slot.period) || slot.period < 1 || slot.period > 8) {
      throw fail(400, 'Each slot period must be an integer from 1 to 8.');
    }
    if (seen.has(slot.period)) throw fail(400, `Duplicate schedule period: ${slot.period}.`);
    seen.add(slot.period);
    const stored = { period: slot.period, title: str(slot.title, 120) };
    const teacher = optionalText(slot.teacher, 80, 'Teacher');
    const room = optionalText(slot.room, 40, 'Room');
    if (teacher !== undefined) stored.teacher = teacher;
    if (room !== undefined) stored.room = room;
    return stored;
  });
  return slots.sort((a, b) => a.period - b.period);
}

function validateSaveBody(body) {
  assertExactKeys(body, ['slots', 'lunch', 'source', 'reviewed'], [], 'schedule');
  if (body.reviewed !== true) {
    throw fail(400, 'The class list must be reviewed and explicitly confirmed.');
  }
  return {
    slots: validateSlots(body.slots),
    lunch: oneOf(body.lunch, LUNCH_OPTIONS),
    source: oneOf(body.source, SOURCE_OPTIONS)
  };
}

function storedItem(record) {
  return {
    status: record.status,
    slots: record.slots.map((slot) => ({ ...slot })),
    lunch: record.lunch,
    source: record.source,
    updatedAt: record.updatedAt
  };
}

function skippedRecord(studentId) {
  return {
    id: studentId,
    status: 'skipped',
    slots: [],
    lunch: 'unknown',
    source: null,
    updatedAt: now()
  };
}

function skipWithoutErasing(store, student) {
  const existing = store.get(PERSONAL_SCHEDULE_TYPE, student.id);
  if (existing && (existing.status === 'saved' || existing.status === 'skipped')) {
    return existing;
  }
  const record = skippedRecord(student.id);
  store.put(PERSONAL_SCHEDULE_TYPE, record);
  return record;
}

/** Read-only projection of the signed-in student's private record. */
export function personalScheduleItem(store, user) {
  const student = requireStudent(user);
  const record = store.get(PERSONAL_SCHEDULE_TYPE, student.id);
  if (!record) return { ...NEW_ITEM, slots: [] };
  return storedItem(record);
}

/**
 * The shared router exposes get/post/patch/delete but not put, while this
 * route's fixed contract is PUT. Register through the existing post helper and
 * retag only the route we just added; no other route or core behaviour changes.
 */
function registerPut(router, path, handler) {
  router.post(path, handler);
  const route = router.routes[router.routes.length - 1];
  route.method = 'PUT';
}

export function registerPersonalSchedule(router) {
  router.get('/api/me/schedule', ({ store, user }) => ({
    item: personalScheduleItem(store, user)
  }));

  registerPut(router, '/api/me/schedule', ({ store, user, body }) => {
    const student = requireStudent(user);
    const confirmed = validateSaveBody(body);
    const record = {
      id: student.id,
      status: 'saved',
      slots: confirmed.slots,
      lunch: confirmed.lunch,
      source: confirmed.source,
      updatedAt: now()
    };
    store.put(PERSONAL_SCHEDULE_TYPE, record);
    return { item: personalScheduleItem(store, student) };
  });

  router.post('/api/me/schedule/skip', ({ store, user }) => {
    const student = requireStudent(user);
    return { item: storedItem(skipWithoutErasing(store, student)) };
  });

  router.delete('/api/me/schedule', ({ store, user }) => {
    const student = requireStudent(user);
    const existing = store.get(PERSONAL_SCHEDULE_TYPE, student.id);
    if (existing && existing.status === 'skipped') {
      return { item: storedItem(existing) };
    }
    const record = skippedRecord(student.id);
    store.put(PERSONAL_SCHEDULE_TYPE, record);
    return { item: storedItem(record) };
  });
}
