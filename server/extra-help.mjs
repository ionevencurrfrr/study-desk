/**
 * Extra-help sessions, student RSVPs, follows, preferences and in-app notices.
 *
 * Contract: EXTRA-HELP-API.md. Scope is deliberately manual teacher publishing
 * only: no OneNote import, no email, no attendance record, no booking capacity.
 *
 * Permissions are stricter than the shared class helper: only a verified
 * teacher who currently owns the class may publish, edit, cancel or read the
 * roster, and only a verified student with an approved membership in the same
 * campus may read a session, follow the class or RSVP. Admins and parents have
 * no access to this initial feature.
 */
import { fail, id, now } from './utils.mjs';

export const EXTRA_HELP_TIME_ZONE = 'America/New_York';
export const EXTRA_HELP_LIST_LIMIT = 50;
export const EXTRA_HELP_REMINDER_MS = 30 * 60 * 1000;
export const EXTRA_HELP_MAX_DURATION_MINUTES = 6 * 60;

const RECENT_CANCEL_DAYS = 14;
const NOTICE_TTL_DAYS = 30;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const STUDENT_NOTICE_KINDS = new Set(['published', 'changed', 'cancelled']);
const TEACHER_NOTICE_KINDS = new Set(['rsvp']);
const SESSION_TYPES = new Set(['student', 'teacher']);

// --------------------------------------------------------------- validation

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

function textField(value, max, label, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw fail(400, `${label} is required.`);
    return '';
  }
  if (typeof value !== 'string') throw fail(400, `${label} must be text.`);
  const trimmed = value.trim();
  if (required && !trimmed) throw fail(400, `${label} cannot be empty.`);
  if (trimmed.length > max) throw fail(400, `${label} must be at most ${max} characters.`);
  return trimmed;
}

function parseLocalDate(value) {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) {
    throw fail(400, 'date must be YYYY-MM-DD.');
  }
  const [year, month, day] = value.split('-').map(Number);
  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, day);
  check.setUTCHours(0, 0, 0, 0);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw fail(400, 'date must be a real calendar date.');
  }
  return { year, month, day };
}

function parseLocalTime(value, label) {
  if (typeof value !== 'string' || !TIME_PATTERN.test(value)) {
    throw fail(400, `${label} must be HH:mm in 24-hour time.`);
  }
  const [hour, minute] = value.split(':').map(Number);
  return { hour, minute };
}

// ------------------------------------------------- America/New_York calendar

const FORMATTERS = new Map();

function zoneFormatter() {
  let formatter = FORMATTERS.get(EXTRA_HELP_TIME_ZONE);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: EXTRA_HELP_TIME_ZONE,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
    FORMATTERS.set(EXTRA_HELP_TIME_ZONE, formatter);
  }
  return formatter;
}

function localPartsAt(ms) {
  const parts = Object.fromEntries(
    zoneFormatter().formatToParts(new Date(ms))
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value])
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second)
  };
}

function utcOffsetAt(ms) {
  const local = localPartsAt(ms);
  const asUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/**
 * Convert a New York wall clock time to an exact instant. Two distinct probes
 * outside the transition catch both sides of DST. A missing candidate is a
 * spring-forward gap; two valid candidates are a fall-back overlap. Neither is
 * silently normalised.
 */
function newYorkInstant(date, time) {
  const wall = new Date(0);
  wall.setUTCFullYear(date.year, date.month - 1, date.day);
  wall.setUTCHours(time.hour, time.minute, 0, 0);
  const wallMs = wall.getTime();
  const candidates = new Set();
  for (const probe of [wallMs, wallMs - 26 * 60 * 60 * 1000, wallMs + 26 * 60 * 60 * 1000]) {
    const candidate = wallMs - utcOffsetAt(probe);
    const local = localPartsAt(candidate);
    if (
      local.year === date.year && local.month === date.month && local.day === date.day &&
      local.hour === time.hour && local.minute === time.minute
    ) {
      candidates.add(candidate);
    }
  }
  const label = `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')} ${String(time.hour).padStart(2, '0')}:${String(time.minute).padStart(2, '0')}`;
  if (candidates.size === 0) {
    throw fail(400, `${label} does not exist in America/New_York because of the daylight-saving change.`);
  }
  if (candidates.size > 1) {
    throw fail(400, `${label} is ambiguous in America/New_York because of the daylight-saving change.`);
  }
  return [...candidates][0];
}

function parseSessionWindow(body, { requireFuture = true } = {}) {
  const date = parseLocalDate(body.date);
  const startTime = parseLocalTime(body.startTime, 'startTime');
  const endTime = parseLocalTime(body.endTime, 'endTime');
  const startsAtMs = newYorkInstant(date, startTime);
  const endsAtMs = newYorkInstant(date, endTime);
  if (endsAtMs <= startsAtMs) {
    throw fail(400, 'endTime must be later than startTime on the same New York date.');
  }
  if ((endsAtMs - startsAtMs) / 60000 > EXTRA_HELP_MAX_DURATION_MINUTES) {
    throw fail(400, `An extra-help session can be at most ${EXTRA_HELP_MAX_DURATION_MINUTES} minutes long.`);
  }
  if (requireFuture && startsAtMs <= Date.now()) {
    throw fail(400, 'Extra-help sessions must start in the future.');
  }
  return {
    date: body.date,
    startTime: body.startTime,
    endTime: body.endTime,
    startsAt: new Date(startsAtMs).toISOString(),
    endsAt: new Date(endsAtMs).toISOString()
  };
}

function parseSessionFields(body, label) {
  return {
    title: textField(body.title, 120, `${label} title`, { required: true }),
    ...parseSessionWindow(body),
    location: textField(body.location, 160, `${label} location`),
    note: textField(body.note, 1000, `${label} note`)
  };
}

/**
 * Full publish-body validation shared by the HTTP route, the push test and the
 * weekly-plan importer. It rejects past/ambiguous/DST-invalid windows before
 * any caller writes a session.
 */
export function validatePublishBody(body) {
  assertExactKeys(body, ['title', 'date', 'startTime', 'endTime', 'location'], ['note'], 'session');
  return parseSessionFields(body, 'session');
}

function parseVersion(value) {
  if (!Number.isInteger(value) || value < 1) {
    throw fail(400, 'expectedVersion must be a positive integer.');
  }
  return value;
}

// ------------------------------------------------------------------ access

function requireFeatureUser(user) {
  if (!user || !user.verified || !SESSION_TYPES.has(user.role)) {
    throw fail(403, 'A verified student or teacher account is required.');
  }
  return user;
}

function classroomOf(store, classId) {
  const classroom = store.get('classes', classId);
  return classroom && typeof classroom === 'object' ? classroom : null;
}

function teacherOwnsClass(store, user, classroom) {
  return Boolean(
    user && user.role === 'teacher' && user.verified &&
    classroom && !classroom.archived &&
    classroom.teacherId === user.id &&
    classroom.campus === user.campus
  );
}

function studentInClass(store, user, classroom) {
  if (!user || user.role !== 'student' || !user.verified || !classroom || classroom.archived) return false;
  if (classroom.campus !== user.campus) return false;
  const membership = store.get('memberships', `${classroom.id}:${user.id}`);
  return membership?.status === 'approved';
}

function canReadSession(store, user, session) {
  if (!user || !user.verified || !session) return false;
  const classroom = classroomOf(store, session.classId);
  if (!classroom) return false;
  if (user.role === 'teacher') return teacherOwnsClass(store, user, classroom);
  if (user.role === 'student') return studentInClass(store, user, classroom);
  return false;
}

function requireOwnedSession(store, user, sessionId) {
  if (!user || !user.verified || user.role !== 'teacher') {
    throw fail(403, 'Only a verified class owner teacher can do that.');
  }
  const session = store.get('extraHelpSessions', sessionId);
  if (!session) throw fail(404, 'Extra-help session not found.');
  const classroom = classroomOf(store, session.classId);
  if (!classroom) throw fail(404, 'Extra-help session not found.');
  if (!teacherOwnsClass(store, user, classroom)) {
    throw fail(403, 'Only the teacher who owns this class can do that.');
  }
  return { session, classroom };
}

function requirePublisher(store, user, classId) {
  if (!user || !user.verified || user.role !== 'teacher') {
    throw fail(403, 'Verified teacher access required.');
  }
  const classroom = classroomOf(store, classId);
  if (!classroom) throw fail(404, 'Class not found.');
  if (!teacherOwnsClass(store, user, classroom)) {
    throw fail(403, 'Only the teacher who owns this class can publish extra help.');
  }
  return classroom;
}

// -------------------------------------------------------------- projections

function teacherView(store, teacherId) {
  const teacher = store.get('users', teacherId);
  return { id: teacherId, displayName: teacher?.displayName || 'Teacher' };
}

function rsvpRecordId(sessionId, userId) {
  return `${sessionId}:${userId}`;
}

function activeRsvp(store, sessionId, userId) {
  const record = store.get('extraHelpRsvps', rsvpRecordId(sessionId, userId));
  return Boolean(record && record.active === true && record.sessionId === sessionId && record.userId === userId);
}

function attendeeItems(store, session) {
  const classroom = classroomOf(store, session.classId);
  if (!classroom) return [];
  const items = [];
  for (const record of store.list('extraHelpRsvps')) {
    if (record.sessionId !== session.id || record.active !== true) continue;
    const student = store.get('users', record.userId);
    if (!student || !studentInClass(store, student, classroom)) continue;
    items.push({ id: student.id, displayName: student.displayName });
  }
  return items.sort((left, right) =>
    String(left.displayName).localeCompare(String(right.displayName)) || left.id.localeCompare(right.id)
  );
}

function sessionView(store, session, viewer, { owner = false } = {}) {
  const classroom = classroomOf(store, session.classId);
  const view = {
    id: session.id,
    classId: session.classId,
    classTitle: classroom?.title || 'Class',
    teacher: teacherView(store, session.teacherId),
    title: session.title,
    date: session.date,
    startTime: session.startTime,
    endTime: session.endTime,
    startsAt: session.startsAt,
    endsAt: session.endsAt,
    timeZone: EXTRA_HELP_TIME_ZONE,
    location: session.location,
    note: session.note,
    status: session.status,
    version: session.version,
    myRsvp: Boolean(viewer && activeRsvp(store, session.id, viewer.id))
  };
  if (owner) view.attendeeCount = attendeeItems(store, session).length;
  return view;
}

// -------------------------------------------------------------- preferences

function defaultPreferences() {
  return { reminders: false, rsvpUpdates: false };
}

function preferencesFor(store, user) {
  const record = store.get('extraHelpPreferences', user?.id ?? '');
  return {
    reminders: record?.reminders === true,
    // This initial feature has no student-facing RSVP-update feed.
    rsvpUpdates: user?.role === 'teacher' ? record?.rsvpUpdates === true : false
  };
}

function noticeTextFor(user) {
  if (user?.role === 'teacher') {
    return 'Reminders are in-app notices only. Publishing alerts approved students who follow the class; RSVP updates require opt-in.';
  }
  return 'RSVP means you plan to attend; it is not attendance or a reserved seat. Reminders are in-app notices only.';
}

// ------------------------------------------------------------------ notices

function noticeId(prefix, parts) {
  return [prefix, ...parts].join(':');
}

function noticeExpiry(createdAt) {
  return new Date(Date.parse(createdAt) + NOTICE_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

function makeNotice({ id: noticeIdValue, userId, session, kind, title, text, createdAt }) {
  return {
    id: noticeIdValue,
    userId,
    sessionId: session.id,
    classId: session.classId,
    kind,
    title,
    text,
    createdAt,
    expiresAt: noticeExpiry(createdAt)
  };
}

function putNotice(store, notice) {
  if (store.get('extraHelpNotices', notice.id)) return;
  store.put('extraHelpNotices', notice);
}

function formatWhen(session) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: EXTRA_HELP_TIME_ZONE,
    weekday: 'short', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit'
  }).format(new Date(session.startsAt));
}

function formatStartTime(session) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: EXTRA_HELP_TIME_ZONE,
    hour: 'numeric', minute: '2-digit'
  }).format(new Date(session.startsAt));
}

function classLabel(classroom) {
  return classroom?.title || 'Extra help';
}

function locationPhrase(session) {
  return session.location ? ` in ${session.location}` : '';
}

function eventNoticeCopy(store, session, kind) {
  const classroom = classroomOf(store, session.classId);
  const label = classLabel(classroom);
  const when = formatWhen(session);
  if (kind === 'published') {
    return {
      title: 'Extra help published',
      text: `${label}: "${session.title}" on ${when}${locationPhrase(session)}.`
    };
  }
  if (kind === 'changed') {
    return {
      title: 'Extra help changed',
      text: `${label}: "${session.title}" changed to ${when}${locationPhrase(session)}.`
    };
  }
  return {
    title: 'Extra help cancelled',
    text: `${label}: "${session.title}" on ${when} was cancelled.`
  };
}

function followerRecipients(store, session) {
  const classroom = classroomOf(store, session.classId);
  if (!classroom) return [];
  const seen = new Map();
  for (const follow of store.list('extraHelpFollows')) {
    if (follow.classId !== session.classId || follow.following !== true) continue;
    const student = store.get('users', follow.userId);
    if (!student || !studentInClass(store, student, classroom)) continue;
    seen.set(student.id, student);
  }
  return [...seen.values()];
}

function rsvpRecipients(store, session) {
  const classroom = classroomOf(store, session.classId);
  if (!classroom) return [];
  const seen = new Map();
  for (const record of store.list('extraHelpRsvps')) {
    if (record.sessionId !== session.id || record.active !== true) continue;
    const student = store.get('users', record.userId);
    if (!student || !studentInClass(store, student, classroom)) continue;
    seen.set(student.id, student);
  }
  return [...seen.values()];
}

function eventRecipients(store, session, { includeFollowers, includeRsvps }) {
  const seen = new Map();
  if (includeFollowers) {
    for (const student of followerRecipients(store, session)) seen.set(student.id, student);
  }
  if (includeRsvps) {
    for (const student of rsvpRecipients(store, session)) seen.set(student.id, student);
  }
  return [...seen.values()];
}

function writeEventNotices(store, session, recipients, kind, createdAt) {
  const copy = eventNoticeCopy(store, session, kind);
  for (const student of recipients) {
    putNotice(store, makeNotice({
      id: noticeId(`eh-${kind}`, [session.id, kind === 'cancelled' ? '' : `v${session.version}`, student.id].filter(Boolean)),
      userId: student.id,
      session,
      kind,
      title: copy.title,
      text: copy.text,
      createdAt
    }));
  }
}

function maybeWriteTeacherRsvpNotice(store, { session, classroom, student, state, revision, createdAt }) {
  const teacher = store.get('users', classroom.teacherId);
  if (!teacher || !teacherOwnsClass(store, teacher, classroom)) return;
  if (!preferencesFor(store, teacher).rsvpUpdates) return;
  const when = formatWhen(session);
  const text = state === 'in'
    ? `${student.displayName} plans to attend "${session.title}" on ${when}.`
    : `${student.displayName} withdrew from "${session.title}" on ${when}.`;
  const notice = makeNotice({
    id: noticeId('eh-rsvp', [session.id, student.id, `r${revision}`, state, teacher.id]),
    userId: teacher.id,
    session,
    kind: 'rsvp',
    title: state === 'in' ? 'New RSVP' : 'RSVP withdrawn',
    text,
    createdAt
  });
  putNotice(store, notice);
}

function noticeIsEligible(store, user, notice, preferences, atMs) {
  if (!notice || notice.userId !== user.id) return false;
  const createdAt = Date.parse(notice.createdAt);
  if (!Number.isFinite(createdAt) || createdAt > atMs) return false;
  const expiresAt = Date.parse(notice.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= atMs) return false;
  const session = store.get('extraHelpSessions', notice.sessionId);
  if (!session || notice.classId !== session.classId) return false;
  const classroom = classroomOf(store, session.classId);
  if (!classroom) return false;

  if (user.role === 'student') {
    if (!STUDENT_NOTICE_KINDS.has(notice.kind)) return false;
    return studentInClass(store, user, classroom);
  }
  if (user.role === 'teacher') {
    if (!TEACHER_NOTICE_KINDS.has(notice.kind)) return false;
    if (!preferences.rsvpUpdates) return false;
    return teacherOwnsClass(store, user, classroom);
  }
  return false;
}

function reminderNotice(store, user, session) {
  const classroom = classroomOf(store, session.classId);
  const start = Date.parse(session.startsAt);
  return {
    id: noticeId('eh-reminder', [session.id, `v${session.version}`, user.id]),
    userId: user.id,
    sessionId: session.id,
    classId: session.classId,
    kind: 'reminder',
    title: 'Extra help starts soon',
    text: `${classLabel(classroom)}: "${session.title}" starts at ${formatStartTime(session)}${locationPhrase(session)}.`,
    createdAt: new Date(start - EXTRA_HELP_REMINDER_MS).toISOString(),
    expiresAt: session.startsAt
  };
}

function reminderCandidates(store, user, preferences, atMs) {
  if (!preferences.reminders) return [];
  const out = [];
  for (const session of store.list('extraHelpSessions')) {
    if (session.status !== 'scheduled') continue;
    const start = Date.parse(session.startsAt);
    if (!Number.isFinite(start)) continue;
    if (atMs < start - EXTRA_HELP_REMINDER_MS || atMs >= start) continue;
    const classroom = classroomOf(store, session.classId);
    if (!classroom) continue;
    if (user.role === 'student') {
      if (!studentInClass(store, user, classroom)) continue;
      if (!activeRsvp(store, session.id, user.id)) continue;
    } else if (user.role === 'teacher') {
      if (!teacherOwnsClass(store, user, classroom)) continue;
    } else {
      continue;
    }
    out.push(reminderNotice(store, user, session));
  }
  return out;
}

function publicNotice(record) {
  return {
    id: record.id,
    sessionId: record.sessionId,
    classId: record.classId,
    kind: record.kind,
    title: record.title,
    text: record.text,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt
  };
}

/**
 * Read-only notice projection shared by GET /extra-help/notifications and the
 * optional push worker. It never writes, starts a timer or contacts a provider.
 * Persisted event notices are revalidated against current access; reminders are
 * computed for the current session version and only inside the 30-minute
 * pre-start window.
 */
export function extraHelpNotifications(store, user, at = new Date()) {
  if (!store || typeof store.list !== 'function') throw new TypeError('A store is required.');
  const current = user?.id ? store.get('users', user.id) : null;
  if (!current || !current.verified || !SESSION_TYPES.has(current.role)) return [];
  const atDate = at instanceof Date ? at : new Date(at);
  const atMs = atDate.getTime();
  if (!Number.isFinite(atMs)) throw new TypeError('at must be a valid date.');

  const preferences = preferencesFor(store, current);
  const byId = new Map();
  for (const notice of store.list('extraHelpNotices')) {
    if (notice.userId !== current.id) continue;
    if (!noticeIsEligible(store, current, notice, preferences, atMs)) continue;
    byId.set(notice.id, publicNotice(notice));
  }
  for (const notice of reminderCandidates(store, current, preferences, atMs)) {
    if (!byId.has(notice.id)) byId.set(notice.id, publicNotice(notice));
  }
  return [...byId.values()].sort((left, right) =>
    String(right.createdAt).localeCompare(String(left.createdAt)) || left.id.localeCompare(right.id)
  );
}

// ------------------------------------------------------------------ listing

function listWindow(session, nowMs) {
  const start = Date.parse(session.startsAt);
  if (!Number.isFinite(start)) return false;
  if (session.status === 'scheduled') return start >= nowMs;
  if (session.status === 'cancelled') return start >= nowMs - RECENT_CANCEL_DAYS * 24 * 60 * 60 * 1000;
  return false;
}

function followsFor(store, user) {
  if (user.role !== 'student') return [];
  const follows = [];
  for (const classroom of store.list('classes')) {
    if (!studentInClass(store, user, classroom)) continue;
    const record = store.get('extraHelpFollows', `${classroom.id}:${user.id}`);
    follows.push({ classId: classroom.id, following: record?.following === true });
  }
  return follows.sort((left, right) => left.classId.localeCompare(right.classId));
}

function sessionList(store, user, nowMs) {
  const rows = [];
  for (const session of store.list('extraHelpSessions')) {
    const classroom = classroomOf(store, session.classId);
    if (!classroom) continue;
    const owner = teacherOwnsClass(store, user, classroom);
    if (!owner && !studentInClass(store, user, classroom)) continue;
    if (!listWindow(session, nowMs)) continue;
    rows.push({ session, owner });
  }
  rows.sort((left, right) =>
    String(left.session.startsAt).localeCompare(String(right.session.startsAt)) ||
    left.session.id.localeCompare(right.session.id)
  );
  const truncated = rows.length > EXTRA_HELP_LIST_LIMIT;
  const items = rows.slice(0, EXTRA_HELP_LIST_LIMIT)
    .map(({ session, owner }) => sessionView(store, session, user, { owner }));
  const result = {
    items,
    follows: followsFor(store, user),
    preferences: preferencesFor(store, user),
    notice: noticeTextFor(user)
  };
  if (truncated) {
    result.limit = EXTRA_HELP_LIST_LIMIT;
    result.truncated = true;
  }
  return result;
}

// ------------------------------------------------------------------- routes

function createSessionRecord(classroom, teacher, fields, stamp) {
  return {
    id: id(),
    classId: classroom.id,
    teacherId: teacher.id,
    ...fields,
    timeZone: EXTRA_HELP_TIME_ZONE,
    status: 'scheduled',
    version: 1,
    createdAt: stamp,
    updatedAt: stamp
  };
}

function fieldsMatch(session, fields) {
  return session.title === fields.title &&
    session.date === fields.date &&
    session.startTime === fields.startTime &&
    session.endTime === fields.endTime &&
    session.startsAt === fields.startsAt &&
    session.endsAt === fields.endsAt &&
    session.location === fields.location &&
    session.note === fields.note;
}

export function registerExtraHelp(router) {
  // Literal paths are registered before the dynamic PATCH route so that
  // /extra-help/preferences can never be read as a session id.
  router.get('/api/extra-help/preferences', ({ store, user }) => {
    requireFeatureUser(user);
    return { item: preferencesFor(store, user) };
  });

  router.patch('/api/extra-help/preferences', ({ store, user, body }) => {
    requireFeatureUser(user);
    assertExactKeys(body, [], ['reminders', 'rsvpUpdates'], 'preferences');
    if (!Object.hasOwn(body, 'reminders') && !Object.hasOwn(body, 'rsvpUpdates')) {
      throw fail(400, 'Provide reminders or rsvpUpdates.');
    }
    for (const key of ['reminders', 'rsvpUpdates']) {
      if (Object.hasOwn(body, key) && typeof body[key] !== 'boolean') {
        throw fail(400, `${key} must be true or false.`);
      }
    }
    if (user.role === 'student' && body.rsvpUpdates === true) {
      throw fail(400, 'Student RSVP update notices are not available.');
    }
    const current = preferencesFor(store, user);
    const updated = {
      reminders: Object.hasOwn(body, 'reminders') ? body.reminders : current.reminders,
      rsvpUpdates: user.role === 'student'
        ? false
        : (Object.hasOwn(body, 'rsvpUpdates') ? body.rsvpUpdates : current.rsvpUpdates)
    };
    store.put('extraHelpPreferences', { id: user.id, ...updated, updatedAt: now() });
    return { item: updated };
  });

  router.get('/api/extra-help/notifications', ({ store, user }) => {
    requireFeatureUser(user);
    return {
      items: extraHelpNotifications(store, user, new Date()),
      notice: noticeTextFor(user)
    };
  });

  router.get('/api/extra-help', ({ store, user }) => {
    requireFeatureUser(user);
    return sessionList(store, user, Date.now());
  });

  router.post('/api/classes/:classId/extra-help', ({ store, user, body, params }) => {
    // The class id comes from the path, never from caller-supplied body data.
    const classroom = requirePublisher(store, user, params.classId);
    return publish(store, user, classroom, body);
  });

  router.post('/api/classes/:classId/extra-help-follow', ({ store, user, body, params }) => {
    if (!user || !user.verified || user.role !== 'student') {
      throw fail(403, 'Only a verified student can follow a class.');
    }
    assertExactKeys(body, ['following'], [], 'follow');
    if (typeof body.following !== 'boolean') throw fail(400, 'following must be true or false.');
    const classId = params.classId;
    if (body.following) {
      const classroom = classroomOf(store, classId);
      if (!classroom || !studentInClass(store, user, classroom)) {
        throw fail(403, 'You do not have access to this class.');
      }
    }
    const recordId = `${classId}:${user.id}`;
    const existing = store.get('extraHelpFollows', recordId);
    if (!existing && body.following === false) {
      // An unfollow for a class that was never followed is a no-op, not a new
      // row for an arbitrary caller-supplied class id.
      return { item: { classId, following: false } };
    }
    store.tx(() => {
      store.put('extraHelpFollows', {
        id: recordId,
        classId,
        userId: user.id,
        following: body.following,
        ...(existing ? { createdAt: existing.createdAt } : { createdAt: now() }),
        updatedAt: now()
      });
    });
    return { item: { classId, following: body.following } };
  });

  router.patch('/api/extra-help/:id', ({ store, user, body, params }) => {
    if (!user || !user.verified || user.role !== 'teacher') {
      throw fail(403, 'Only a verified class owner teacher can edit extra help.');
    }
    assertExactKeys(body, ['expectedVersion', 'title', 'date', 'startTime', 'endTime', 'location'], ['note'], 'session');
    const expectedVersion = parseVersion(body.expectedVersion);
    const fields = parseSessionFields(body, 'session');
    return store.tx(() => {
      const { session, classroom } = requireOwnedSession(store, user, params.id);
      if (session.status === 'cancelled') {
        throw fail(409, 'A cancelled extra-help session cannot be edited.');
      }
      if (session.version !== expectedVersion) {
        throw fail(409, 'This extra-help session changed. Reload it before saving.');
      }
      if (fieldsMatch(session, fields)) {
        return { item: sessionView(store, session, user, { owner: true }) };
      }
      const updated = {
        ...session,
        ...fields,
        version: session.version + 1,
        updatedAt: now()
      };
      store.put('extraHelpSessions', updated);
      writeEventNotices(
        store,
        updated,
        eventRecipients(store, updated, { includeFollowers: true, includeRsvps: true }),
        'changed',
        updated.updatedAt
      );
      return { item: sessionView(store, updated, user, { owner: true }) };
    });
  });

  router.post('/api/extra-help/:id/cancel', ({ store, user, body, params }) => {
    if (!user || !user.verified || user.role !== 'teacher') {
      throw fail(403, 'Only a verified class owner teacher can cancel extra help.');
    }
    assertExactKeys(body, ['expectedVersion'], [], 'cancel');
    const expectedVersion = parseVersion(body.expectedVersion);
    return store.tx(() => {
      const { session } = requireOwnedSession(store, user, params.id);
      if (session.version !== expectedVersion) {
        throw fail(409, 'This extra-help session changed. Reload it before cancelling.');
      }
      if (session.status === 'cancelled') {
        return { item: sessionView(store, session, user, { owner: true }) };
      }
      if (session.status !== 'scheduled') {
        throw fail(409, 'Only a scheduled extra-help session can be cancelled.');
      }
      const stamp = now();
      const updated = {
        ...session,
        status: 'cancelled',
        cancelledAt: stamp,
        updatedAt: stamp
      };
      store.put('extraHelpSessions', updated);
      writeEventNotices(
        store,
        updated,
        eventRecipients(store, updated, { includeFollowers: true, includeRsvps: true }),
        'cancelled',
        stamp
      );
      return { item: sessionView(store, updated, user, { owner: true }) };
    });
  });

  router.post('/api/extra-help/:id/rsvp', ({ store, user, body, params }) => {
    if (!user || !user.verified || user.role !== 'student') {
      throw fail(403, 'Only a verified student can RSVP.');
    }
    assertExactKeys(body, ['attending'], [], 'rsvp');
    if (typeof body.attending !== 'boolean') throw fail(400, 'attending must be true or false.');
    const session = store.get('extraHelpSessions', params.id);
    if (!session) throw fail(404, 'Extra-help session not found.');
    const classroom = classroomOf(store, session.classId);
    const canRead = Boolean(classroom) && studentInClass(store, user, classroom);
    const existing = store.get('extraHelpRsvps', rsvpRecordId(session.id, user.id));

    if (!body.attending) {
      if (existing) {
        let item = canRead ? sessionView(store, session, user) : null;
        if (existing.active === true) {
          store.tx(() => {
            const stamp = now();
            const revision = (existing.revision ?? 1) + 1;
            const updated = {
              ...existing,
              active: false,
              revision,
              updatedAt: stamp
            };
            store.put('extraHelpRsvps', updated);
            if (classroom) {
              maybeWriteTeacherRsvpNotice(store, {
                session, classroom, student: user, state: 'out', revision, createdAt: stamp
              });
            }
          });
          item = canRead ? sessionView(store, session, user) : null;
        }
        return { item, attending: false };
      }
      if (!canRead) {
        throw fail(403, 'You do not have access to this extra-help session.');
      }
      return { item: sessionView(store, session, user), attending: false };
    }

    if (!canRead) throw fail(403, 'You do not have access to this extra-help session.');
    if (existing?.active === true) {
      return { item: sessionView(store, session, user), attending: true };
    }
    if (session.status !== 'scheduled') {
      throw fail(409, 'This extra-help session is not open for RSVP.');
    }
    if (Date.parse(session.startsAt) <= Date.now()) {
      throw fail(409, 'This extra-help session has already started.');
    }

    let item = null;
    store.tx(() => {
      const stamp = now();
      const revision = (existing?.revision ?? 0) + 1;
      const record = {
        id: rsvpRecordId(session.id, user.id),
        sessionId: session.id,
        classId: session.classId,
        userId: user.id,
        active: true,
        revision,
        createdAt: existing?.createdAt ?? stamp,
        updatedAt: stamp
      };
      store.put('extraHelpRsvps', record);
      maybeWriteTeacherRsvpNotice(store, {
        session, classroom, student: user, state: 'in', revision, createdAt: stamp
      });
      item = sessionView(store, session, user);
    });
    return { item, attending: true };
  });

  router.get('/api/extra-help/:id/attendees', ({ store, user, params }) => {
    const { session } = requireOwnedSession(store, user, params.id);
    const items = attendeeItems(store, session);
    return { items, count: items.length };
  });
}

/** Publish helper shared by the route and the push integration test. */
export function publish(store, teacher, classroom, body) {
  const current = classroomOf(store, classroom?.id);
  if (!current || !teacherOwnsClass(store, teacher, current)) {
    throw fail(403, 'Only the teacher who owns this class can publish extra help.');
  }
  const fields = validatePublishBody(body);
  const stamp = now();
  const session = createSessionRecord(current, teacher, fields, stamp);
  store.tx(() => {
    store.put('extraHelpSessions', session);
    writeEventNotices(
      store,
      session,
      eventRecipients(store, session, { includeFollowers: true, includeRsvps: false }),
      'published',
      stamp
    );
  });
  return { item: sessionView(store, session, teacher, { owner: true }) };
}
