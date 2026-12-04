/**
 * River Dell classrooms, enrollment, class conversations and Now/Next schedules.
 *
 * Contract: COMMUNITY-API.md. This module owns the `classes`, `memberships`,
 * `classPosts` and `postReports` document types only. It never returns a join
 * code to a student, parent, admin or unrelated teacher, and it never stores
 * attendance or room-location data.
 */
import { randomBytes } from 'node:crypto';

import { classAccess, isClassMember, requireVerified } from './access.mjs';
import { fail, id, now, oneOf, str } from './utils.mjs';

export const DEFAULT_TIME_ZONE = 'America/New_York';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const MAX_SCHEDULE_WINDOWS = 12;
const MAX_EXCEPTIONS = 60;
const POST_KINDS = ['announcement', 'discussion'];
const REPORT_REASONS = ['harassment', 'spam', 'unsafe', 'off_topic', 'other'];
const REPORT_STATUSES = ['open', 'reviewed', 'dismissed'];
const REPORT_RESOLUTIONS = ['reviewed', 'dismissed'];
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

// --------------------------------------------------------------- validation

function assertObject(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, 'Expected a JSON object.');
  return body;
}

function assertOnlyKeys(body, allowed) {
  assertObject(body);
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw fail(400, `Unknown field: ${key}.`);
  }
}

function minutesOf(time) {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

/** A teacher-entered meeting window. This is not an official bell schedule. */
export function validateSchedule(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw fail(400, 'schedule must be an array.');
  if (value.length > MAX_SCHEDULE_WINDOWS) throw fail(400, `A class can have at most ${MAX_SCHEDULE_WINDOWS} meeting windows.`);
  return value.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw fail(400, 'Each schedule entry must be an object.');
    for (const key of Object.keys(entry)) {
      if (!['days', 'start', 'end'].includes(key)) throw fail(400, `Unknown schedule field: ${key}.`);
    }
    if (!Array.isArray(entry.days) || entry.days.length === 0) throw fail(400, 'Each schedule entry needs at least one weekday.');
    const days = entry.days;
    const seen = new Set();
    for (const day of days) {
      if (!Number.isInteger(day) || day < 0 || day > 6) throw fail(400, 'Weekdays must be integers from 0 (Sunday) to 6 (Saturday).');
      if (seen.has(day)) throw fail(400, 'A weekday can appear only once per meeting window.');
      seen.add(day);
    }
    if (typeof entry.start !== 'string' || !TIME_PATTERN.test(entry.start)) throw fail(400, 'Start time must be HH:mm in 24-hour time.');
    if (typeof entry.end !== 'string' || !TIME_PATTERN.test(entry.end)) throw fail(400, 'End time must be HH:mm in 24-hour time.');
    if (minutesOf(entry.end) <= minutesOf(entry.start)) throw fail(400, 'A meeting window must end after it starts.');
    return { days: [...days], start: entry.start, end: entry.end };
  });
}

/** Optional date exceptions: a closed day or one modified meeting window. */
export function validateExceptions(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw fail(400, 'exceptions must be an array.');
  if (value.length > MAX_EXCEPTIONS) throw fail(400, `A class can have at most ${MAX_EXCEPTIONS} date exceptions.`);
  const dates = new Set();
  return value.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw fail(400, 'Each exception must be an object.');
    for (const key of Object.keys(entry)) {
      if (!['date', 'closed', 'start', 'end', 'note'].includes(key)) throw fail(400, `Unknown exception field: ${key}.`);
    }
    if (typeof entry.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) {
      throw fail(400, 'Exception dates must be YYYY-MM-DD.');
    }
    const parsed = new Date(`${entry.date}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== entry.date) {
      throw fail(400, 'Exception dates must be real calendar dates.');
    }
    if (dates.has(entry.date)) throw fail(400, 'Each exception date can appear only once.');
    dates.add(entry.date);
    if (Object.hasOwn(entry, 'closed') && typeof entry.closed !== 'boolean') throw fail(400, 'closed must be true or false.');
    const closed = entry.closed === true;
    const note = str(entry.note, 120, false);
    if (closed) {
      if (Object.hasOwn(entry, 'start') || Object.hasOwn(entry, 'end')) {
        throw fail(400, 'A closed date cannot also define meeting times.');
      }
      return { date: entry.date, closed: true, ...(note ? { note } : {}) };
    }
    if (typeof entry.start !== 'string' || !TIME_PATTERN.test(entry.start)) throw fail(400, 'Exception start time must be HH:mm.');
    if (typeof entry.end !== 'string' || !TIME_PATTERN.test(entry.end)) throw fail(400, 'Exception end time must be HH:mm.');
    if (minutesOf(entry.end) <= minutesOf(entry.start)) throw fail(400, 'An exception must end after it starts.');
    return { date: entry.date, closed: false, start: entry.start, end: entry.end, ...(note ? { note } : {}) };
  });
}

export function validateTimeZone(value) {
  const timeZone = value === undefined || value === null ? DEFAULT_TIME_ZONE : value;
  if (typeof timeZone !== 'string' || !timeZone.trim()) throw fail(400, 'timeZone must be an IANA time zone.');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date());
  } catch {
    throw fail(400, 'timeZone must be a valid IANA time zone.');
  }
  return timeZone;
}

// ------------------------------------------------------------------- codes

export function generateJoinCode() {
  const bytes = randomBytes(CODE_LENGTH);
  let code = '';
  for (let index = 0; index < CODE_LENGTH; index += 1) code += CODE_ALPHABET[bytes[index] % CODE_ALPHABET.length];
  return code;
}

function uniqueJoinCode(store) {
  const used = new Set(store.list('classes').map((entry) => entry.code));
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const code = generateJoinCode();
    if (!used.has(code)) return code;
  }
  throw fail(500, 'Could not generate a unique class code. Try again.');
}

function normalizeCode(value) {
  if (typeof value !== 'string') throw fail(404, 'No open class matches that code.');
  const code = value.trim().toUpperCase().replace(/[\s-]/g, '');
  if (!new RegExp(`^[A-Z2-9]{${CODE_LENGTH}}$`).test(code)) throw fail(404, 'No open class matches that code.');
  return code;
}

function findOpenClassByCode(store, code) {
  return store.list('classes').find((entry) =>
    entry.code === code && entry.codeEnabled !== false && !entry.archived
  ) || null;
}

// ---------------------------------------------------------------- schedules

function safeTimeZone(value) {
  const candidate = typeof value === 'string' && value ? value : DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

const LOCAL_FORMATTERS = new Map();
function localFormatter(timeZone) {
  let formatter = LOCAL_FORMATTERS.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short'
    });
    LOCAL_FORMATTERS.set(timeZone, formatter);
  }
  return formatter;
}

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function localParts(at, timeZone) {
  const parts = Object.fromEntries(
    localFormatter(timeZone).formatToParts(at)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value])
  );
  let hour = Number(parts.hour);
  if (hour === 24) hour = 0;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour,
    minute: Number(parts.minute),
    weekday: WEEKDAYS[parts.weekday] ?? 0
  };
}

function dateString(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function addLocalDays(parts, offset) {
  const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + offset));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(),
    date: dateString(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate())
  };
}

/**
 * Compute Now/Next from explicitly configured section meeting times only.
 * There is no default bell schedule. A date exception can close a day or
 * replace that day's window with one modified window.
 */
export function computeNowNext(classes, at = new Date(), defaultTimeZone = DEFAULT_TIME_ZONE) {
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) throw fail(400, 'A valid reference date is required.');
  if (!Array.isArray(classes)) throw fail(400, 'classes must be an array.');
  const topZone = safeTimeZone(defaultTimeZone);
  const topLocal = localParts(at, topZone);
  const asOf = at.toISOString();
  const today = [];
  const nextCandidates = [];

  for (const classroom of classes) {
    const schedule = Array.isArray(classroom.schedule) ? classroom.schedule : [];
    if (!schedule.length) continue;
    const exceptions = Array.isArray(classroom.exceptions) ? classroom.exceptions : [];
    const zone = safeTimeZone(classroom.timeZone);
    const local = localParts(at, zone);
    const nowMinutes = local.hour * 60 + local.minute;

    for (let offset = 0; offset <= 14; offset += 1) {
      const day = addLocalDays(local, offset);
      const exception = exceptions.find((entry) => entry?.date === day.date);
      if (exception?.closed) continue;

      const regularWindows = schedule.filter((entry) => Array.isArray(entry.days) && entry.days.includes(day.weekday));
      // A modified-opening exception changes the times of a day the class
      // already meets; it never invents a meeting on a non-class day.
      const windows = exception && !exception.closed
        ? (regularWindows.length ? [{ start: exception.start, end: exception.end }] : [])
        : regularWindows;

      for (const window of windows) {
        if (!TIME_PATTERN.test(window.start) || !TIME_PATTERN.test(window.end)) continue;
        const startMinutes = minutesOf(window.start);
        const endMinutes = minutesOf(window.end);
        const event = {
          classId: classroom.id,
          title: classroom.title,
          subject: classroom.subject,
          period: classroom.period,
          teacher: classroom.teacher ?? null,
          start: window.start,
          end: window.end,
          day: day.date,
          timeZone: zone,
          status: offset === 0
            ? (nowMinutes >= endMinutes ? 'ended' : nowMinutes >= startMinutes ? 'now' : 'upcoming')
            : 'upcoming'
        };
        if (offset === 0) today.push(event);
        if (offset > 0 || startMinutes > nowMinutes) nextCandidates.push(event);
      }
    }
  }

  today.sort((left, right) => left.start.localeCompare(right.start) || left.title.localeCompare(right.title));
  nextCandidates.sort((left, right) =>
    left.day.localeCompare(right.day) || left.start.localeCompare(right.start) || left.title.localeCompare(right.title)
  );
  return {
    asOf,
    timeZone: topZone,
    date: dateString(topLocal.year, topLocal.month, topLocal.day),
    now: today.find((event) => event.status === 'now') ?? null,
    next: nextCandidates[0] ?? null,
    today
  };
}

// ------------------------------------------------------------------- views

function teacherView(store, teacherId) {
  const teacher = store.get('users', teacherId);
  return { id: teacherId, displayName: teacher?.displayName || 'Teacher' };
}

function membershipCounts(store, classId) {
  let pending = 0;
  let approved = 0;
  for (const membership of store.list('memberships')) {
    if (membership.classId !== classId) continue;
    if (membership.status === 'pending') pending += 1;
    if (membership.status === 'approved') approved += 1;
  }
  return { pendingCount: pending, approvedCount: approved };
}

function classView(store, classroom, viewer, extra = {}) {
  const owner = Boolean(viewer?.verified) && viewer.id === classroom.teacherId && viewer.role === 'teacher';
  const view = {
    id: classroom.id,
    campus: classroom.campus,
    title: classroom.title,
    subject: classroom.subject,
    period: classroom.period,
    term: classroom.term,
    teacher: teacherView(store, classroom.teacherId),
    schedule: classroom.schedule ?? [],
    timeZone: classroom.timeZone || DEFAULT_TIME_ZONE,
    exceptions: classroom.exceptions ?? [],
    archived: Boolean(classroom.archived),
    createdAt: classroom.createdAt,
    ...extra
  };
  if (owner) {
    view.code = classroom.code;
    view.codeEnabled = classroom.codeEnabled !== false;
    if (classroom.codeRotatedAt) view.codeRotatedAt = classroom.codeRotatedAt;
  } else if (viewer?.verified && viewer.role === 'admin') {
    // Admins need the safe enrollment state to manage a section, never the code.
    view.codeEnabled = classroom.codeEnabled !== false;
  }
  return view;
}

function requireOwner(classroom, user) {
  if (!user || user.role !== 'teacher' || classroom.teacherId !== user.id) {
    throw fail(403, 'Only the teacher who owns this class can do that.');
  }
  return user;
}

function publicMember(store, membership) {
  const user = store.get('users', membership.userId);
  return {
    userId: membership.userId,
    displayName: user?.displayName || 'Former student',
    verified: Boolean(user?.verified),
    status: membership.status,
    joinedAt: membership.createdAt,
    decidedAt: membership.decidedAt ?? null
  };
}

function postView(store, post, viewer, classroom, reports) {
  const author = store.get('users', post.authorId);
  const owner = viewer.role === 'teacher' && classroom.teacherId === viewer.id;
  const canDelete = owner || (post.authorId === viewer.id && post.kind === 'discussion');
  const reportedByMe = reports.some((report) =>
    report.postId === post.id && report.reporterId === viewer.id && report.status === 'open'
  );
  return {
    id: post.id,
    classId: post.classId,
    kind: post.kind,
    title: post.title || '',
    body: post.body,
    author: {
      id: post.authorId,
      displayName: author?.displayName || 'Former member',
      role: author?.role || 'student'
    },
    isOwn: post.authorId === viewer.id,
    canDelete,
    reportedByMe,
    deleted: false,
    createdAt: post.createdAt
  };
}

// ------------------------------------------------------------------ routes

export function registerClassrooms(router) {
  // ----- class collections
  router.get('/api/classes', ({ store, user }) => {
    if (user.role === 'parent') throw fail(403, 'Parents do not have general classroom access.');
    if (user.role === 'admin') {
      const items = store.list('classes')
        .slice()
        .sort((a, b) => String(a.title).localeCompare(String(b.title)))
        .map((classroom) => classView(store, classroom, user, membershipCounts(store, classroom.id)));
      return { items };
    }
    if (user.role === 'teacher') {
      if (!user.verified) throw fail(403, 'Verified teacher access required.');
      const items = store.list('classes')
        .filter((classroom) => classroom.teacherId === user.id)
        .sort((a, b) => String(a.term).localeCompare(String(b.term)) || String(a.title).localeCompare(String(b.title)))
        .map((classroom) => classView(store, classroom, user, membershipCounts(store, classroom.id)));
      return { items };
    }
    if (user.role !== 'student') throw fail(403, 'No classroom view is available for this account.');
    const items = [];
    for (const membership of store.list('memberships')) {
      if (membership.userId !== user.id || !['pending', 'approved'].includes(membership.status)) continue;
      const classroom = store.get('classes', membership.classId);
      if (!classroom || classroom.archived) continue;
      if (membership.status === 'approved' && !isClassMember(store, user, classroom.id)) continue;
      items.push(classView(store, classroom, user, { membershipStatus: membership.status }));
    }
    items.sort((a, b) => String(a.title).localeCompare(String(b.title)));
    return { items };
  });

  router.post('/api/classes', ({ store, user, body }) => {
    requireVerified(user, ['teacher']);
    assertOnlyKeys(body, ['title', 'subject', 'period', 'term', 'schedule', 'timeZone', 'exceptions']);
    const title = str(body.title, 120);
    const subject = str(body.subject, 80);
    const period = str(body.period, 40);
    const term = str(body.term, 40);
    const schedule = validateSchedule(body.schedule);
    const exceptions = validateExceptions(body.exceptions);
    const timeZone = validateTimeZone(body.timeZone);
    const classroom = {
      id: id(),
      teacherId: user.id,
      campus: user.campus,
      title,
      subject,
      period,
      term,
      code: uniqueJoinCode(store),
      codeEnabled: true,
      archived: false,
      schedule,
      timeZone,
      exceptions,
      createdAt: now()
    };
    store.put('classes', classroom);
    return { item: classView(store, classroom, user, membershipCounts(store, classroom.id)) };
  });

  // Literal routes are registered before the /:id route for clarity.
  router.post('/api/classes/preview', ({ store, user, body }) => {
    if (user.role !== 'student') throw fail(403, 'Only students use class codes to request enrollment.');
    assertOnlyKeys(body, ['code']);
    const code = normalizeCode(body.code);
    const classroom = findOpenClassByCode(store, code);
    // A code for the other campus must be indistinguishable from a code that
    // does not exist, otherwise preview becomes a campus directory probe.
    if (!classroom || classroom.campus !== user.campus) throw fail(404, 'No open class matches that code.');
    const existing = store.get('memberships', `${classroom.id}:${user.id}`);
    return {
      item: {
        id: classroom.id,
        campus: classroom.campus,
        title: classroom.title,
        subject: classroom.subject,
        period: classroom.period,
        term: classroom.term,
        teacher: teacherView(store, classroom.teacherId),
        membershipStatus: existing && ['pending', 'approved'].includes(existing.status) ? existing.status : null
      }
    };
  });

  router.post('/api/classes/join', ({ store, user, body }) => {
    if (user.role !== 'student') throw fail(403, 'Only students can request to join a class.');
    assertOnlyKeys(body, ['code']);
    const code = normalizeCode(body.code);
    const classroom = findOpenClassByCode(store, code);
    if (!classroom) throw fail(404, 'No open class matches that code.');
    if (classroom.campus !== user.campus) throw fail(403, 'That class belongs to a different River Dell campus.');

    const membershipId = `${classroom.id}:${user.id}`;
    const existing = store.get('memberships', membershipId);
    if (existing?.status === 'removed') throw fail(403, 'Your enrollment was removed. Ask the teacher to reinstate you.');
    if (existing) {
      return {
        item: {
          classId: classroom.id,
          className: classroom.title,
          status: existing.status,
          teacher: teacherView(store, classroom.teacherId)
        }
      };
    }
    const membership = {
      id: membershipId,
      classId: classroom.id,
      userId: user.id,
      status: 'pending',
      createdAt: now()
    };
    store.put('memberships', membership);
    return {
      item: {
        classId: classroom.id,
        className: classroom.title,
        status: 'pending',
        teacher: teacherView(store, classroom.teacherId)
      }
    };
  });

  // ----- class detail and management
  router.get('/api/classes/:id', ({ store, user, params }) => {
    const classroom = classAccess(store, user, params.id);
    const extra = {};
    if (user.role === 'student') {
      const membership = store.get('memberships', `${classroom.id}:${user.id}`);
      extra.membershipStatus = membership?.status ?? null;
    }
    if (user.role === 'teacher' && classroom.teacherId === user.id) {
      Object.assign(extra, membershipCounts(store, classroom.id));
    }
    return { item: classView(store, classroom, user, extra) };
  });

  router.patch('/api/classes/:id', ({ store, user, body, params }) => {
    const classroom = classAccess(store, user, params.id, true);
    const administrator = user.verified && user.role === 'admin';
    if (!administrator) requireOwner(classroom, user);
    assertOnlyKeys(body, ['title', 'subject', 'period', 'term', 'schedule', 'timeZone', 'exceptions', 'codeEnabled', 'archived']);
    if (administrator) {
      for (const key of Object.keys(body)) {
        if (!['codeEnabled', 'archived'].includes(key)) {
          throw fail(403, 'Administrators may only disable the join code or archive this class.');
        }
      }
      if (Object.hasOwn(body, 'codeEnabled') && body.codeEnabled !== false) {
        throw fail(403, 'Administrators can disable a join code but cannot enable or read one.');
      }
      if (Object.hasOwn(body, 'archived') && body.archived !== true) {
        throw fail(403, 'Administrators can archive a class but cannot restore it.');
      }
    }
    const changes = {};
    if (Object.hasOwn(body, 'title')) changes.title = str(body.title, 120);
    if (Object.hasOwn(body, 'subject')) changes.subject = str(body.subject, 80);
    if (Object.hasOwn(body, 'period')) changes.period = str(body.period, 40);
    if (Object.hasOwn(body, 'term')) changes.term = str(body.term, 40);
    if (Object.hasOwn(body, 'schedule')) changes.schedule = validateSchedule(body.schedule);
    if (Object.hasOwn(body, 'exceptions')) changes.exceptions = validateExceptions(body.exceptions);
    if (Object.hasOwn(body, 'timeZone')) changes.timeZone = validateTimeZone(body.timeZone);
    if (Object.hasOwn(body, 'codeEnabled')) {
      if (typeof body.codeEnabled !== 'boolean') throw fail(400, 'codeEnabled must be true or false.');
      changes.codeEnabled = body.codeEnabled;
    }
    if (Object.hasOwn(body, 'archived')) {
      if (typeof body.archived !== 'boolean') throw fail(400, 'archived must be true or false.');
      changes.archived = body.archived;
      if (body.archived) changes.codeEnabled = false;
    }
    if (Object.keys(changes).length === 0) throw fail(400, 'No class changes were provided.');
    const updated = { ...classroom, ...changes, updatedAt: now() };
    store.put('classes', updated);
    return { item: classView(store, updated, user, membershipCounts(store, updated.id)) };
  });

  router.post('/api/classes/:id/code/rotate', ({ store, user, params }) => {
    const classroom = classAccess(store, user, params.id, true);
    const administrator = user.verified && user.role === 'admin';
    if (!administrator) requireOwner(classroom, user);
    const rotatedAt = now();
    const updated = {
      ...classroom,
      code: uniqueJoinCode(store),
      // An administrator may invalidate a revoked teacher's code but never
      // receives the replacement. The verified owner can re-enable it later.
      codeEnabled: administrator ? false : true,
      codeRotatedAt: rotatedAt,
      updatedAt: rotatedAt
    };
    store.put('classes', updated);
    return {
      item: administrator
        ? { id: updated.id, codeEnabled: false, codeRotatedAt: rotatedAt }
        : { id: updated.id, code: updated.code, codeEnabled: true, codeRotatedAt: rotatedAt }
    };
  });

  // ----- roster and enrollment decisions
  router.get('/api/classes/:id/roster', ({ store, user, params }) => {
    const classroom = classAccess(store, user, params.id);
    const staff = user.verified && (user.role === 'admin' || (user.role === 'teacher' && classroom.teacherId === user.id));
    const groups = { pending: [], approved: [], removed: [] };
    for (const membership of store.list('memberships')) {
      if (membership.classId !== classroom.id) continue;
      if (!staff && membership.status !== 'approved') continue;
      if (!Object.hasOwn(groups, membership.status)) continue;
      groups[membership.status].push(publicMember(store, membership));
    }
    for (const status of Object.keys(groups)) {
      groups[status].sort((left, right) => left.displayName.localeCompare(right.displayName));
    }
    return {
      items: {
        pending: groups.pending,
        approved: groups.approved,
        removed: groups.removed,
        counts: { pending: groups.pending.length, approved: groups.approved.length, removed: groups.removed.length }
      }
    };
  });

  router.patch('/api/classes/:id/memberships/:userId', ({ store, user, body, params }) => {
    const classroom = classAccess(store, user, params.id, true);
    requireOwner(classroom, user);
    assertOnlyKeys(body, ['status']);
    const status = oneOf(body.status, ['approved', 'removed']);
    const target = store.get('users', params.userId);
    const membership = store.get('memberships', `${classroom.id}:${params.userId}`);
    if (!target || !membership) throw fail(404, 'That enrollment request was not found.');
    if (target.role !== 'student') throw fail(400, 'Only student enrollments can be decided here.');

    const decidedAt = now();
    const updated = {
      ...membership,
      status,
      decidedAt,
      decidedBy: user.id,
      updatedAt: decidedAt,
      ...(status === 'approved' ? { approvedAt: decidedAt } : { removedAt: decidedAt })
    };
    store.tx(() => {
      store.put('memberships', updated);
      if (status === 'approved' && !target.verified) {
        // A verified teacher approving a section may verify that student, but
        // access still requires the approved membership checked everywhere.
        store.put('users', {
          ...target,
          verified: true,
          approvalStatus: 'approved',
          verifiedAt: decidedAt,
          verifiedBy: user.id
        });
      }
    });
    const latest = store.get('users', target.id) ?? target;
    return { item: { classId: classroom.id, userId: target.id, status, verified: Boolean(latest.verified) } };
  });

  // ----- class posts: announcements and discussions
  router.get('/api/classes/:id/posts', ({ store, user, params, query }) => {
    const classroom = classAccess(store, user, params.id);
    let limit = 50;
    if (query.limit !== undefined) {
      limit = Number(query.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw fail(400, 'limit must be between 1 and 100.');
    }
    const reports = store.list('postReports');
    const items = store.list('classPosts')
      .filter((post) => post.classId === classroom.id && !post.deletedAt)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, limit)
      .map((post) => postView(store, post, user, classroom, reports));
    return { items };
  });

  router.post('/api/classes/:id/posts', ({ store, user, body, params }) => {
    const classroom = classAccess(store, user, params.id);
    if (user.role === 'admin') throw fail(403, 'Administrators do not post in class conversations.');
    assertOnlyKeys(body, ['kind', 'title', 'body']);
    const kind = body.kind === undefined ? 'discussion' : oneOf(body.kind, POST_KINDS);
    const owner = user.role === 'teacher' && classroom.teacherId === user.id;
    if (kind === 'announcement' && !owner) throw fail(403, 'Only the class teacher can post an announcement.');
    const title = str(body.title, 120, kind === 'announcement');
    const text = str(body.body, 4000);
    const post = {
      id: id(),
      classId: classroom.id,
      authorId: user.id,
      kind,
      title,
      body: text,
      createdAt: now(),
      deleted: false
    };
    store.put('classPosts', post);
    return { item: postView(store, post, user, classroom, []) };
  });

  router.delete('/api/classes/:id/posts/:postId', ({ store, user, params }) => {
    const classroom = classAccess(store, user, params.id);
    const post = store.get('classPosts', params.postId);
    if (!post || post.classId !== classroom.id || post.deletedAt) throw fail(404, 'Post not found.');
    const owner = user.role === 'teacher' && classroom.teacherId === user.id;
    const author = post.authorId === user.id && post.kind === 'discussion';
    if (!owner && !author) throw fail(403, 'You cannot delete this post.');
    const deletedAt = now();
    store.put('classPosts', {
      ...post, deleted: true, deletedAt, deletedBy: user.id, updatedAt: deletedAt
    });
    return { item: { id: post.id, classId: classroom.id, deleted: true, deletedAt } };
  });

  router.post('/api/classes/:id/posts/:postId/report', ({ store, user, body, params }) => {
    const classroom = classAccess(store, user, params.id);
    if (user.role === 'admin') throw fail(403, 'Administrators resolve reports; they do not file them.');
    assertOnlyKeys(body, ['reason', 'details']);
    const post = store.get('classPosts', params.postId);
    if (!post || post.classId !== classroom.id || post.deletedAt) throw fail(404, 'Post not found.');
    if (post.authorId === user.id) throw fail(400, 'You cannot report your own post.');
    const reason = oneOf(body.reason, REPORT_REASONS);
    const details = str(body.details, 300, false);
    const open = store.list('postReports').find((report) =>
      report.postId === post.id && report.reporterId === user.id && report.status === 'open'
    );
    if (open) throw fail(409, 'You already have an open report for this post.');
    const report = {
      id: id(),
      classId: classroom.id,
      postId: post.id,
      reporterId: user.id,
      reason,
      details,
      status: 'open',
      createdAt: now()
    };
    store.put('postReports', report);
    return { item: { id: report.id, classId: classroom.id, postId: post.id, status: 'open', createdAt: report.createdAt } };
  });

  router.get('/api/classes/:id/reports', ({ store, user, params, query }) => {
    const classroom = classAccess(store, user, params.id, true);
    requireOwner(classroom, user);
    let status = null;
    if (query.status !== undefined && query.status !== 'all') status = oneOf(query.status, REPORT_STATUSES);
    const items = store.list('postReports')
      .filter((report) => report.classId === classroom.id && (!status || report.status === status))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .map((report) => {
        const post = store.get('classPosts', report.postId);
        const author = post ? store.get('users', post.authorId) : null;
        return {
          id: report.id,
          classId: report.classId,
          postId: report.postId,
          reason: report.reason,
          details: report.details,
          status: report.status,
          createdAt: report.createdAt,
          resolvedAt: report.resolvedAt ?? null,
          post: post ? {
            id: post.id,
            kind: post.kind,
            title: post.title || '',
            body: post.body,
            deleted: Boolean(post.deletedAt),
            createdAt: post.createdAt,
            author: {
              id: post.authorId,
              displayName: author?.displayName || 'Former member'
            }
          } : null
        };
      });
    return { items };
  });

  router.patch('/api/classes/:id/reports/:reportId', ({ store, user, body, params }) => {
    const classroom = classAccess(store, user, params.id, true);
    requireOwner(classroom, user);
    assertOnlyKeys(body, ['status', 'removePost']);
    const report = store.get('postReports', params.reportId);
    if (!report || report.classId !== classroom.id) throw fail(404, 'Report not found.');
    if (!Object.hasOwn(body, 'status') && !Object.hasOwn(body, 'removePost')) {
      throw fail(400, 'Provide status or removePost.');
    }
    if (Object.hasOwn(body, 'status') && !REPORT_RESOLUTIONS.includes(body.status)) {
      throw fail(400, `status must be one of: ${REPORT_RESOLUTIONS.join(', ')}.`);
    }
    if (Object.hasOwn(body, 'removePost') && typeof body.removePost !== 'boolean') {
      throw fail(400, 'removePost must be true or false.');
    }
    const resolvedAt = now();
    const updatedReport = {
      ...report,
      ...(Object.hasOwn(body, 'status') ? { status: body.status, resolvedAt, resolvedBy: user.id } : {}),
      updatedAt: resolvedAt
    };
    store.tx(() => {
      if (body.removePost === true) {
        const post = store.get('classPosts', report.postId);
        if (post && post.classId === classroom.id && !post.deletedAt) {
          store.put('classPosts', {
            ...post, deleted: true, deletedAt: resolvedAt, deletedBy: user.id, updatedAt: resolvedAt
          });
        }
      }
      store.put('postReports', updatedReport);
    });
    const post = store.get('classPosts', report.postId);
    return {
      item: {
        id: updatedReport.id,
        classId: classroom.id,
        postId: updatedReport.postId,
        status: updatedReport.status,
        resolvedAt: updatedReport.resolvedAt ?? null,
        post: post ? { id: post.id, deleted: Boolean(post.deletedAt) } : null
      }
    };
  });

  // ----- private Now/Next schedule
  router.get('/api/schedule', ({ store, user }) => {
    if (user.role !== 'student' && user.role !== 'teacher') {
      throw fail(403, 'Schedules are available to students and teachers.');
    }
    const classes = [];
    if (user.role === 'student') {
      for (const membership of store.list('memberships')) {
        if (membership.userId !== user.id || membership.status !== 'approved') continue;
        const classroom = store.get('classes', membership.classId);
        if (!classroom || !isClassMember(store, user, classroom.id)) continue;
        classes.push(classroom);
      }
    } else {
      for (const classroom of store.list('classes')) {
        if (classroom.teacherId !== user.id) continue;
        if (!isClassMember(store, user, classroom.id)) continue;
        classes.push(classroom);
      }
    }
    const prepared = classes.map((classroom) => ({
      id: classroom.id,
      title: classroom.title,
      subject: classroom.subject,
      period: classroom.period,
      teacher: teacherView(store, classroom.teacherId),
      schedule: classroom.schedule ?? [],
      timeZone: classroom.timeZone || DEFAULT_TIME_ZONE,
      exceptions: classroom.exceptions ?? []
    }));
    return { item: computeNowNext(prepared, new Date(), DEFAULT_TIME_ZONE) };
  });
}
