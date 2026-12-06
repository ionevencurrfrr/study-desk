// Real HTTP + real SQLite tests for manual extra-help sessions, RSVPs,
// follows, preferences, attendee privacy, in-app notices and reminders.
//
// Every record here is synthetic. No real student data, credentials, VAPID
// keys, email transport or external notification is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';

import { createApp, createUser } from './core.mjs';
import { createCommunityApp } from './app.mjs';
import {
  EXTRA_HELP_TIME_ZONE,
  extraHelpNotifications,
  registerExtraHelp
} from './extra-help.mjs';

const PASSWORD = 'correct horse 9';
const tempDirs = [];
let usernameCounter = 0;

process.on('exit', () => {
  for (const dir of tempDirs) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

function tempDb() {
  const dir = mkdtempSync(joinPath(tmpdir(), 'study-desk-extra-help-'));
  tempDirs.push(dir);
  return joinPath(dir, 'community.sqlite');
}

// --------------------------------------------------------------- transport

function rawRequest(base, path, { method = 'GET', body, headers = {} } = {}) {
  const url = new URL(path, base);
  const payload = body === undefined ? null : JSON.stringify(body);
  const allHeaders = { origin: base, ...headers };
  if (payload !== null) {
    allHeaders['content-type'] = 'application/json';
    allHeaders['content-length'] = Buffer.byteLength(payload);
  }
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers: allHeaders }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, json, text });
      });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('request timeout')));
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function cookieFrom(response) {
  return (response.headers['set-cookie'] || []).map((value) => value.split(';')[0]).join('; ');
}

async function startApp(t, { dbPath = ':memory:', community = false } = {}) {
  const app = community
    ? createCommunityApp({ dbPath, push: { publicKey: '', privateKey: '', subject: '' } })
    : createApp({ dbPath, register: [registerExtraHelp] });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const ctx = {
    app,
    base,
    async close() {
      await new Promise((resolve) => {
        if (!app.server.listening) return resolve();
        app.server.close(resolve);
      });
      try { app.store.close(); } catch { /* already closed */ }
    }
  };
  t.after(async () => { await ctx.close(); });
  return ctx;
}

function assertStatus(response, status, label = '') {
  assert.equal(response.status, status, `${label} ${response.text}`.trim());
  return response;
}

function client(ctx, session) {
  return {
    get: (path) => rawRequest(ctx.base, path, { headers: { cookie: session.cookie } }),
    send: (method, path, body) => rawRequest(ctx.base, path, {
      method,
      body,
      headers: { cookie: session.cookie, 'x-csrf-token': session.csrf }
    })
  };
}

async function login(ctx, username) {
  const response = assertStatus(await rawRequest(ctx.base, '/api/auth/login', {
    method: 'POST', body: { username, password: PASSWORD }
  }), 200, `login ${username}`);
  return { cookie: cookieFrom(response), csrf: response.json.csrfToken };
}

// ------------------------------------------------------------- synthetic data

function nextUsername(label) {
  usernameCounter += 1;
  return `${label}.${usernameCounter}`;
}

async function makeAccount(ctx, {
  role = 'student', campus = 'rdhs', verified = true, displayName, username
} = {}) {
  const name = username ?? nextUsername(role);
  const user = createUser(ctx.app.store, {
    username: name,
    displayName: displayName ?? name,
    password: PASSWORD,
    role,
    campus,
    verified
  });
  const session = await login(ctx, name);
  return { user, ...session };
}

function seedClass(ctx, teacher, overrides = {}) {
  const classroom = {
    id: randomUUID(),
    teacherId: teacher.user.id,
    campus: teacher.user.campus,
    title: 'Algebra 2',
    subject: 'Math',
    period: 'Period 3',
    term: 'Spring 2027',
    code: 'ABC23456',
    codeEnabled: true,
    archived: false,
    schedule: [{ days: [1, 2, 3, 4, 5], start: '09:00', end: '09:45' }],
    timeZone: EXTRA_HELP_TIME_ZONE,
    exceptions: [],
    createdAt: new Date().toISOString(),
    ...overrides
  };
  ctx.app.store.put('classes', classroom);
  return classroom;
}

function enroll(ctx, classroom, student, status = 'approved') {
  const membership = {
    id: `${classroom.id}:${student.user.id}`,
    classId: classroom.id,
    userId: student.user.id,
    status,
    createdAt: new Date().toISOString()
  };
  ctx.app.store.put('memberships', membership);
  return membership;
}

function revoke(ctx, classroom, student) {
  const id = `${classroom.id}:${student.user.id}`;
  const existing = ctx.app.store.get('memberships', id);
  assert.ok(existing, 'membership exists before revoke');
  ctx.app.store.put('memberships', {
    ...existing,
    status: 'removed',
    decidedAt: new Date().toISOString()
  });
}

async function roster(ctx) {
  const teacher = await makeAccount(ctx, { role: 'teacher', displayName: 'Ms. Rivera' });
  const classroom = seedClass(ctx, teacher);
  const a = await makeAccount(ctx, { displayName: 'Roster Name A' });
  const b = await makeAccount(ctx, { displayName: 'Roster Name B' });
  const outsider = await makeAccount(ctx, { displayName: 'Outsider Student' });
  enroll(ctx, classroom, a);
  enroll(ctx, classroom, b);
  return { teacher, classroom, a, b, outsider };
}

// ------------------------------------------------------------ date helpers

function pad(value) {
  return String(value).padStart(2, '0');
}

function nyParts(at) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: EXTRA_HELP_TIME_ZONE,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(at)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value])
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`
  };
}

function futureNyDate(daysAhead = 7) {
  return nyParts(new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000)).date;
}

function sessionBody(overrides = {}) {
  return {
    title: 'Review session',
    date: futureNyDate(7),
    startTime: '15:30',
    endTime: '16:30',
    location: 'Room 210',
    note: 'Bring questions.',
    ...overrides
  };
}

function nthSunday(year, monthIndex, nth) {
  const first = new Date(Date.UTC(year, monthIndex, 1));
  const day = 1 + ((7 - first.getUTCDay()) % 7) + (nth - 1) * 7;
  return new Date(Date.UTC(year, monthIndex, day));
}

function nextTransition(which) {
  const now = Date.now();
  const thisYear = new Date().getUTCFullYear();
  for (let year = thisYear; year <= thisYear + 4; year += 1) {
    const date = which === 'spring' ? nthSunday(year, 2, 2) : nthSunday(year, 10, 1);
    if (date.getTime() > now + 2 * 24 * 60 * 60 * 1000) return date.toISOString().slice(0, 10);
  }
  throw new Error('no future DST transition found');
}

/** A real session beginning 20-50 minutes from now, used for live reminders. */
function upcomingWindow() {
  for (let minutes = 20; minutes < 70; minutes += 1) {
    const start = new Date(Date.now() + minutes * 60 * 1000);
    start.setSeconds(0, 0);
    const end = new Date(start.getTime() + 30 * 60 * 1000);
    const starts = nyParts(start);
    const ends = nyParts(end);
    if (starts.date === ends.date && start.getTime() > Date.now()) {
      return { date: starts.date, startTime: starts.time, endTime: ends.time };
    }
  }
  throw new Error('could not build an upcoming local window');
}

function seedSessionRow(ctx, {
  classroom, teacher, startsAt, status = 'scheduled', version = 1,
  title = 'Seeded session', location = 'Room 101'
}) {
  const start = new Date(startsAt);
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  const starts = nyParts(start);
  const ends = nyParts(end);
  const id = randomUUID();
  const stamp = new Date().toISOString();
  const row = {
    id,
    classId: classroom.id,
    teacherId: teacher.user.id,
    title,
    date: starts.date,
    startTime: starts.time,
    endTime: ends.time,
    startsAt: start.toISOString(),
    endsAt: end.toISOString(),
    timeZone: EXTRA_HELP_TIME_ZONE,
    location,
    note: '',
    status,
    version,
    createdAt: stamp,
    updatedAt: stamp
  };
  ctx.app.store.put('extraHelpSessions', row);
  return row;
}

async function notificationsFor(ctx, account) {
  const response = assertStatus(await client(ctx, account).get('/api/extra-help/notifications'), 200);
  return response.json.items;
}

function exportFor(ctx, account, at = new Date()) {
  const user = ctx.app.store.get('users', account.user.id);
  return extraHelpNotifications(ctx.app.store, user, at);
}

// ================================================================ publishing

test('owner teacher publishes one manual session with a real New York conversion', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, a } = await roster(ctx);
  const body = sessionBody();

  const created = assertStatus(await client(ctx, teacher).send('POST', `/api/classes/${classroom.id}/extra-help`, body), 200);
  const item = created.json.item;
  assert.equal(item.classId, classroom.id);
  assert.equal(item.classTitle, 'Algebra 2');
  assert.equal(item.teacher.displayName, 'Ms. Rivera');
  assert.equal(item.title, body.title);
  assert.equal(item.date, body.date);
  assert.equal(item.startTime, '15:30');
  assert.equal(item.endTime, '16:30');
  assert.equal(item.timeZone, 'America/New_York');
  assert.equal(item.status, 'scheduled');
  assert.equal(item.version, 1);
  assert.equal(item.myRsvp, false);
  assert.equal(item.attendeeCount, 0, 'owner projection includes the count');

  const start = new Date(item.startsAt);
  const end = new Date(item.endsAt);
  assert.equal(Number.isNaN(start.getTime()), false);
  assert.equal(nyParts(start).date, body.date);
  assert.equal(nyParts(start).time, '15:30');
  assert.equal(nyParts(end).time, '16:30');
  assert.equal(end.getTime() - start.getTime(), 60 * 60 * 1000);
  assert.equal(ctx.app.store.get('extraHelpSessions', item.id).title, body.title);

  const studentList = assertStatus(await client(ctx, a).get('/api/extra-help'), 200);
  assert.equal(studentList.json.items.length, 1);
  assert.equal(studentList.json.items[0].myRsvp, false);
  assert.equal(Object.hasOwn(studentList.json.items[0], 'attendeeCount'), false);
  assert.equal(JSON.stringify(studentList.json).includes('Roster Name B'), false);

  const teacherList = assertStatus(await client(ctx, teacher).get('/api/extra-help'), 200);
  assert.equal(teacherList.json.items.length, 1);
  assert.equal(teacherList.json.items[0].attendeeCount, 0);
  assert.deepEqual(teacherList.json.preferences, { reminders: false, rsvpUpdates: false });
  assert.equal(typeof teacherList.json.notice, 'string');
  assert.ok(teacherList.json.notice.length > 0);

  assert.deepEqual(ctx.app.store.list('homeworkStates'), []);
  assert.deepEqual(ctx.app.store.list('personalSchedules'), []);
});

test('only the verified owner teacher can publish; students, parents, admins and other teachers cannot', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom } = await roster(ctx);
  const student = await makeAccount(ctx);
  const parent = await makeAccount(ctx, { role: 'parent' });
  const admin = await makeAccount(ctx, { role: 'admin' });
  const unverifiedTeacher = await makeAccount(ctx, { role: 'teacher', verified: false });
  const otherTeacher = await makeAccount(ctx, { role: 'teacher' });
  const otherClass = seedClass(ctx, otherTeacher, { title: 'Chemistry' });
  const crossCampus = await makeAccount(ctx, { role: 'teacher', campus: 'rdms' });
  const archivedTeacher = await makeAccount(ctx, { role: 'teacher' });
  const archivedClass = seedClass(ctx, archivedTeacher, { title: 'Archived', archived: true, code: 'ZZZ23456' });

  for (const [label, account, classId, expected] of [
    ['student', student, classroom.id, 403],
    ['parent', parent, classroom.id, 403],
    ['admin', admin, classroom.id, 403],
    ['unverified teacher', unverifiedTeacher, classroom.id, 403],
    ['other teacher', otherTeacher, classroom.id, 403],
    ['cross-campus teacher', crossCampus, classroom.id, 403],
    ['archived class owner', archivedTeacher, archivedClass.id, 403],
    ['missing class', teacher, randomUUID(), 404]
  ]) {
    const response = await client(ctx, account).send('POST', `/api/classes/${classId}/extra-help`, sessionBody());
    assert.equal(response.status, expected, `${label}: ${response.text}`);
  }

  const owner = await client(ctx, teacher).send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody());
  assert.equal(owner.status, 200, owner.text);

  ctx.app.store.put('users', { ...ctx.app.store.get('users', teacher.user.id), verified: false });
  const revoked = await client(ctx, teacher).send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody());
  assert.equal(revoked.status, 403, 'verification is revalidated on every publish');
});

test('rejects unknown keys, blank or overlong text, invalid windows and past starts', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom } = await roster(ctx);
  const teacherClient = client(ctx, teacher);
  const future = futureNyDate(7);

  const cases = [
    ['unknown key', { ...sessionBody(), teacherId: teacher.user.id }],
    ['missing title', (() => { const body = sessionBody(); delete body.title; return body; })()],
    ['blank title', sessionBody({ title: '   ' })],
    ['long title', sessionBody({ title: 'x'.repeat(121) })],
    ['long location', sessionBody({ location: 'x'.repeat(161) })],
    ['long note', sessionBody({ note: 'x'.repeat(1001) })],
    ['bad date shape', sessionBody({ date: '2027-2-16' })],
    ['impossible date', sessionBody({ date: '2027-02-30' })],
    ['bad start time', sessionBody({ startTime: '9:30' })],
    ['bad end time', sessionBody({ endTime: '24:00' })],
    ['end equals start', sessionBody({ startTime: '15:30', endTime: '15:30' })],
    ['end before start', sessionBody({ startTime: '15:30', endTime: '15:00' })],
    ['overlong duration', sessionBody({ startTime: '15:00', endTime: '21:01' })],
    ['past start', sessionBody({ date: '2020-01-02' })]
  ];
  for (const [label, body] of cases) {
    const response = await teacherClient.send('POST', `/api/classes/${classroom.id}/extra-help`, body);
    assert.equal(response.status, 400, `${label}: ${response.text}`);
  }

  const empty = await teacherClient.send('POST', `/api/classes/${classroom.id}/extra-help`, {});
  assert.equal(empty.status, 400);

  const noNote = sessionBody({ date: future });
  delete noNote.note;
  const accepted = await teacherClient.send('POST', `/api/classes/${classroom.id}/extra-help`, noNote);
  assert.equal(accepted.status, 200, accepted.text);
  assert.equal(accepted.json.item.note, '');
  assert.equal(accepted.json.item.location, 'Room 210');
});

test('rejects nonexistent and ambiguous New York local times and converts both DST sides', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom } = await roster(ctx);
  const teacherClient = client(ctx, teacher);
  const spring = nextTransition('spring');
  const fall = nextTransition('fall');

  const gap = await teacherClient.send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody({
    date: spring, startTime: '02:30', endTime: '03:30'
  }));
  assert.equal(gap.status, 400, `spring gap: ${gap.text}`);

  const overlap = await teacherClient.send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody({
    date: fall, startTime: '01:30', endTime: '03:00'
  }));
  assert.equal(overlap.status, 400, `fall overlap: ${overlap.text}`);

  // 03:00 on the spring-forward day is EDT (UTC-4) at 07:00Z.
  const springOk = assertStatus(await teacherClient.send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody({
    date: spring, startTime: '03:00', endTime: '04:00'
  })), 200);
  assert.equal(springOk.json.item.startsAt, `${spring}T07:00:00.000Z`);
  assert.equal(springOk.json.item.endsAt, `${spring}T08:00:00.000Z`);

  // 03:00 on the fall-back day is EST (UTC-5) at 08:00Z.
  const fallOk = assertStatus(await teacherClient.send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody({
    date: fall, startTime: '03:00', endTime: '04:00'
  })), 200);
  assert.equal(fallOk.json.item.startsAt, `${fall}T08:00:00.000Z`);
  assert.equal(fallOk.json.item.endsAt, `${fall}T09:00:00.000Z`);
});

// ==================================================================== access

test('lists only upcoming and recent cancelled sessions for eligible students and owners', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, a, b, outsider } = await roster(ctx);
  const pending = await makeAccount(ctx, { displayName: 'Pending Student' });
  enroll(ctx, classroom, pending, 'pending');
  const removed = await makeAccount(ctx, { displayName: 'Removed Student' });
  enroll(ctx, classroom, removed, 'approved');
  revoke(ctx, classroom, removed);

  const otherTeacher = await makeAccount(ctx, { role: 'teacher' });
  const otherClass = seedClass(ctx, otherTeacher, { title: 'Chemistry', code: 'XYZ23456' });
  const otherStudent = await makeAccount(ctx);
  enroll(ctx, otherClass, otherStudent);

  const upcoming = seedSessionRow(ctx, {
    classroom, teacher, startsAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000)
  });
  const past = seedSessionRow(ctx, {
    classroom, teacher, startsAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000)
  });
  const recentCancel = seedSessionRow(ctx, {
    classroom, teacher, startsAt: new Date(Date.now() + 2 * 60 * 60 * 1000), status: 'cancelled'
  });
  seedSessionRow(ctx, {
    classroom, teacher, startsAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000), status: 'cancelled'
  });
  const otherSession = seedSessionRow(ctx, {
    classroom: otherClass, teacher: otherTeacher, startsAt: new Date(Date.now() + 4 * 24 * 60 * 60 * 1000)
  });

  const studentList = assertStatus(await client(ctx, a).get('/api/extra-help'), 200);
  assert.deepEqual(studentList.json.items.map((item) => item.id).sort(), [upcoming.id, recentCancel.id].sort());
  assert.equal(studentList.json.items.some((item) => item.id === past.id), false);
  assert.deepEqual(studentList.json.follows.map((entry) => entry.classId), [classroom.id]);
  assert.deepEqual(studentList.json.follows[0], { classId: classroom.id, following: false });

  const teacherList = assertStatus(await client(ctx, teacher).get('/api/extra-help'), 200);
  assert.deepEqual(teacherList.json.items.map((item) => item.id).sort(), [upcoming.id, recentCancel.id].sort());
  assert.deepEqual(teacherList.json.follows, []);

  for (const account of [pending, removed, outsider]) {
    const response = assertStatus(await client(ctx, account).get('/api/extra-help'), 200);
    assert.deepEqual(response.json.items, [], `${account.user.displayName} sees no sessions`);
  }
  const bList = assertStatus(await client(ctx, b).get('/api/extra-help'), 200);
  assert.deepEqual(bList.json.items.map((item) => item.id).sort(), [upcoming.id, recentCancel.id].sort());

  const otherTeacherList = assertStatus(await client(ctx, otherTeacher).get('/api/extra-help'), 200);
  assert.deepEqual(otherTeacherList.json.items.map((item) => item.id), [otherSession.id]);
  assert.equal(otherStudent.user.id === otherTeacher.user.id, false);
  const otherStudentList = assertStatus(await client(ctx, otherStudent).get('/api/extra-help'), 200);
  assert.deepEqual(otherStudentList.json.items.map((item) => item.id), [otherSession.id]);

  const parent = await makeAccount(ctx, { role: 'parent' });
  const admin = await makeAccount(ctx, { role: 'admin' });
  assert.equal((await client(ctx, parent).get('/api/extra-help')).status, 403);
  assert.equal((await client(ctx, admin).get('/api/extra-help')).status, 403);
});

test('CSRF is required for every extra-help write', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, a } = await roster(ctx);
  const session = assertStatus(await client(ctx, teacher).send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody()), 200).json.item;

  const teacherCookie = { cookie: teacher.cookie };
  const studentCookie = { cookie: a.cookie };
  const attempts = [
    ['publish', teacherCookie, 'POST', `/api/classes/${classroom.id}/extra-help`, sessionBody()],
    ['edit', teacherCookie, 'PATCH', `/api/extra-help/${session.id}`, {
      expectedVersion: 1, ...sessionBody({ title: 'Changed' })
    }],
    ['cancel', teacherCookie, 'POST', `/api/extra-help/${session.id}/cancel`, { expectedVersion: 1 }],
    ['rsvp', studentCookie, 'POST', `/api/extra-help/${session.id}/rsvp`, { attending: true }],
    ['withdraw', studentCookie, 'POST', `/api/extra-help/${session.id}/rsvp`, { attending: false }],
    ['follow', studentCookie, 'POST', `/api/classes/${classroom.id}/extra-help-follow`, { following: true }],
    ['preferences', studentCookie, 'PATCH', '/api/extra-help/preferences', { reminders: true }]
  ];
  for (const [label, headers, method, path, body] of attempts) {
    const response = await rawRequest(ctx.base, path, { method, body, headers });
    assert.equal(response.status, 403, `${label}: ${response.text}`);
  }
  assert.equal((await client(ctx, a).get('/api/extra-help')).status, 200, 'reads still work without CSRF');
});

// ===================================================================== RSVP

test('RSVP is idempotent, counted only for the owner, and never exposes other students', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, a, b } = await roster(ctx);
  const teacherClient = client(ctx, teacher);
  assertStatus(await teacherClient.send('PATCH', '/api/extra-help/preferences', { rsvpUpdates: true }), 200, 'teacher opts in');
  const session = assertStatus(await teacherClient.send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody()), 200).json.item;

  const first = assertStatus(await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true }), 200);
  assert.equal(first.json.attending, true);
  assert.equal(first.json.item.myRsvp, true);
  assert.equal(Object.hasOwn(first.json.item, 'attendeeCount'), false);

  const retry = assertStatus(await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true }), 200);
  assert.equal(retry.json.attending, true);
  assert.equal(retry.json.item.myRsvp, true);
  assert.equal(ctx.app.store.list('extraHelpRsvps').length, 1, 'retry does not create a second grant');
  assert.equal(exportFor(ctx, teacher).filter((notice) => notice.kind === 'rsvp').length, 1, 'retry does not duplicate the teacher notice');

  const teacherList = assertStatus(await teacherClient.get('/api/extra-help'), 200);
  assert.equal(teacherList.json.items[0].attendeeCount, 1);
  const attendees = assertStatus(await teacherClient.get(`/api/extra-help/${session.id}/attendees`), 200);
  assert.deepEqual(attendees.json.items, [{ id: a.user.id, displayName: 'Roster Name A' }]);
  assert.equal(attendees.json.count, 1);
  assert.deepEqual(Object.keys(attendees.json.items[0]).sort(), ['displayName', 'id']);

  const bList = assertStatus(await client(ctx, b).get('/api/extra-help'), 200);
  assert.equal(bList.json.items[0].myRsvp, false);
  assert.equal(Object.hasOwn(bList.json.items[0], 'attendeeCount'), false);
  assert.equal(JSON.stringify(bList.json).includes('Roster Name A'), false, 'no roster or names for another student');
  assert.equal(JSON.stringify(await notificationsFor(ctx, b)).includes('Roster Name A'), false);

  for (const [label, account] of [['student', b], ['other teacher', await makeAccount(ctx, { role: 'teacher' })]]) {
    const response = await client(ctx, account).get(`/api/extra-help/${session.id}/attendees`);
    assert.equal(response.status, 403, `${label}: ${response.text}`);
  }
  const parent = await makeAccount(ctx, { role: 'parent' });
  const admin = await makeAccount(ctx, { role: 'admin' });
  assert.equal((await client(ctx, parent).get(`/api/extra-help/${session.id}/attendees`)).status, 403);
  assert.equal((await client(ctx, admin).get(`/api/extra-help/${session.id}/attendees`)).status, 403);

  assert.equal((await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, {
    attending: true, userId: b.user.id
  })).status, 400, 'other identity is not accepted');
  assert.equal((await client(ctx, teacher).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true })).status, 403);
  assert.equal((await client(ctx, admin).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true })).status, 403);
  assert.equal((await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: 'yes' })).status, 400);
});

test('withdrawal is idempotent and immediately removes the attendee and reminder', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, a } = await roster(ctx);
  assertStatus(await client(ctx, a).send('PATCH', '/api/extra-help/preferences', { reminders: true }), 200);
  assertStatus(await client(ctx, teacher).send('PATCH', '/api/extra-help/preferences', { reminders: true }), 200);
  const session = assertStatus(await client(ctx, teacher).send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody(upcomingWindow())), 200).json.item;

  assertStatus(await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true }), 200);
  const before = exportFor(ctx, a);
  assert.equal(before.filter((notice) => notice.kind === 'reminder').length, 1);

  const withdrawn = assertStatus(await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: false }), 200);
  assert.equal(withdrawn.json.attending, false);
  assert.equal(withdrawn.json.item.myRsvp, false);
  const again = assertStatus(await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: false }), 200);
  assert.equal(again.json.attending, false);

  assert.equal(ctx.app.store.list('extraHelpRsvps').length, 1);
  const record = ctx.app.store.list('extraHelpRsvps')[0];
  assert.equal(record.active, false);
  assert.equal(exportFor(ctx, a).filter((notice) => notice.kind === 'reminder').length, 0);
  assert.equal(exportFor(ctx, teacher).filter((notice) => notice.kind === 'reminder').length, 1, 'teacher still owns the session');

  const attendees = assertStatus(await client(ctx, teacher).get(`/api/extra-help/${session.id}/attendees`), 200);
  assert.equal(attendees.json.count, 0);
  assert.deepEqual(attendees.json.items, []);
  const teacherList = assertStatus(await client(ctx, teacher).get('/api/extra-help'), 200);
  assert.equal(teacherList.json.items[0].attendeeCount, 0);
  assert.equal(ctx.app.store.list('attendance').length, 0);
});

// ====================================================== versions and cancel

test('edit requires expectedVersion, preserves RSVPs and invalidates the old reminder', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, a } = await roster(ctx);
  assertStatus(await client(ctx, a).send('PATCH', '/api/extra-help/preferences', { reminders: true }), 200);
  const teacherClient = client(ctx, teacher);
  const session = assertStatus(await teacherClient.send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody()), 200).json.item;
  assertStatus(await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true }), 200);

  const missing = await teacherClient.send('PATCH', `/api/extra-help/${session.id}`, sessionBody({ title: 'Changed' }));
  assert.equal(missing.status, 400, 'missing expectedVersion is a body error');
  const mismatch = await teacherClient.send('PATCH', `/api/extra-help/${session.id}`, {
    expectedVersion: 99, ...sessionBody({ title: 'Changed' })
  });
  assert.equal(mismatch.status, 409, mismatch.text);
  assert.equal(ctx.app.store.get('extraHelpSessions', session.id).version, 1);

  const newDate = futureNyDate(9);
  const edited = assertStatus(await teacherClient.send('PATCH', `/api/extra-help/${session.id}`, {
    expectedVersion: 1,
    ...sessionBody({ title: 'Moved review', date: newDate, startTime: '16:00', endTime: '17:00' })
  }), 200);
  assert.equal(edited.json.item.version, 2);
  assert.equal(edited.json.item.title, 'Moved review');
  assert.equal(edited.json.item.myRsvp, false, 'teacher projection is not a student RSVP');
  assert.equal(edited.json.item.attendeeCount, 1, 'RSVPs survive an edit');

  const studentAfter = assertStatus(await client(ctx, a).get('/api/extra-help'), 200);
  assert.equal(studentAfter.json.items[0].myRsvp, true);
  const teacherAfter = assertStatus(await teacherClient.get('/api/extra-help'), 200);
  assert.equal(teacherAfter.json.items[0].attendeeCount, 1);

  const newStart = new Date(edited.json.item.startsAt);
  const oldReminder = exportFor(ctx, a, new Date(Date.parse(session.startsAt) - 10 * 60 * 1000))
    .filter((notice) => notice.kind === 'reminder');
  assert.deepEqual(oldReminder, [], 'old-time reminder is gone');
  const fresh = exportFor(ctx, a, new Date(newStart.getTime() - 10 * 60 * 1000))
    .filter((notice) => notice.kind === 'reminder');
  assert.equal(fresh.length, 1);
  assert.match(fresh[0].id, /:v2:/);

  const noop = assertStatus(await teacherClient.send('PATCH', `/api/extra-help/${session.id}`, {
    expectedVersion: 2,
    ...sessionBody({ title: 'Moved review', date: newDate, startTime: '16:00', endTime: '17:00' })
  }), 200);
  assert.equal(noop.json.item.version, 2, 'identical content does not fabricate a version');
});

test('cancel is idempotent at the same version, blocks RSVP and edits, and keeps withdrawal open', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, a, b } = await roster(ctx);
  const teacherClient = client(ctx, teacher);
  assertStatus(await client(ctx, a).send('PATCH', '/api/extra-help/preferences', { reminders: true }), 200);
  const session = assertStatus(await teacherClient.send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody()), 200).json.item;
  assertStatus(await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true }), 200);

  const wrong = await teacherClient.send('POST', `/api/extra-help/${session.id}/cancel`, { expectedVersion: 2 });
  assert.equal(wrong.status, 409);
  assert.equal((await teacherClient.send('POST', `/api/extra-help/${session.id}/cancel`, {})).status, 400);

  const cancelled = assertStatus(await teacherClient.send('POST', `/api/extra-help/${session.id}/cancel`, { expectedVersion: 1 }), 200);
  assert.equal(cancelled.json.item.status, 'cancelled');
  assert.equal(cancelled.json.item.version, 1);
  const retry = assertStatus(await teacherClient.send('POST', `/api/extra-help/${session.id}/cancel`, { expectedVersion: 1 }), 200);
  assert.equal(retry.json.item.status, 'cancelled');
  assert.equal(ctx.app.store.get('extraHelpSessions', session.id).status, 'cancelled');
  const nearStart = new Date(Date.parse(session.startsAt) - 10 * 60 * 1000);
  assert.deepEqual(
    exportFor(ctx, a, nearStart).filter((notice) => notice.kind === 'reminder'),
    [],
    'a cancelled session produces no reminder even while the RSVP is still active'
  );

  const cancelledEdit = await teacherClient.send('PATCH', `/api/extra-help/${session.id}`, {
    expectedVersion: 1, ...sessionBody({ title: 'Zombie session' })
  });
  assert.equal(cancelledEdit.status, 409, cancelledEdit.text);

  const bRsvp = await client(ctx, b).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true });
  assert.equal(bRsvp.status, 409, bRsvp.text);
  const aRetry = await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true });
  assert.equal(aRetry.status, 200, 'an existing RSVP retry stays idempotent');
  const withdrawal = assertStatus(await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: false }), 200);
  assert.equal(withdrawal.json.attending, false);
  assert.equal(withdrawal.json.item.status, 'cancelled');

  assert.equal((await teacherClient.get(`/api/extra-help/${session.id}/attendees`)).json.count, 0);
  assert.deepEqual(ctx.app.store.list('attendance'), []);
  assert.equal(ctx.app.store.list('extraHelpNotices').filter((notice) => notice.kind === 'cancelled').length, 1);
});

// =================================================================== follow

test('follow is opt-in, idempotent, stops notices, and allows only one own unfollow after revocation', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, a, b, outsider } = await roster(ctx);
  const teacherClient = client(ctx, teacher);

  const followed = assertStatus(await client(ctx, a).send('POST', `/api/classes/${classroom.id}/extra-help-follow`, { following: true }), 200);
  assert.deepEqual(followed.json, { item: { classId: classroom.id, following: true } });
  assertStatus(await client(ctx, a).send('POST', `/api/classes/${classroom.id}/extra-help-follow`, { following: true }), 200);
  assert.equal(ctx.app.store.list('extraHelpFollows').length, 1);

  const first = assertStatus(await teacherClient.send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody()), 200).json.item;
  assert.equal(exportFor(ctx, a).filter((notice) => notice.kind === 'published').length, 1);
  assert.equal(exportFor(ctx, b).filter((notice) => notice.kind === 'published').length, 0);

  assertStatus(await client(ctx, a).send('POST', `/api/classes/${classroom.id}/extra-help-follow`, { following: false }), 200);
  assertStatus(await teacherClient.send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody({ title: 'Second session' })), 200);
  assert.equal(exportFor(ctx, a).filter((notice) => notice.kind === 'published').length, 1, 'unfollow stops new notices');

  const forbidden = await client(ctx, outsider).send('POST', `/api/classes/${classroom.id}/extra-help-follow`, { following: true });
  assert.equal(forbidden.status, 403);
  const teacherFollow = await teacherClient.send('POST', `/api/classes/${classroom.id}/extra-help-follow`, { following: true });
  assert.equal(teacherFollow.status, 403);

  assertStatus(await client(ctx, b).send('POST', `/api/classes/${classroom.id}/extra-help-follow`, { following: true }), 200);
  revoke(ctx, classroom, b);
  const unfollowed = assertStatus(await client(ctx, b).send('POST', `/api/classes/${classroom.id}/extra-help-follow`, { following: false }), 200);
  assert.deepEqual(unfollowed.json, { item: { classId: classroom.id, following: false } });
  assert.equal(JSON.stringify(unfollowed.json).includes('Algebra 2'), false, 'unfollow never reveals class details');
  assertStatus(await client(ctx, b).send('POST', `/api/classes/${classroom.id}/extra-help-follow`, { following: false }), 200);

  const list = assertStatus(await client(ctx, b).get('/api/extra-help'), 200);
  assert.deepEqual(list.json.items, []);
  assert.deepEqual(list.json.follows, []);
  assert.equal((await client(ctx, b).send('POST', `/api/classes/${classroom.id}/extra-help-follow`, { following: true })).status, 403);
  assert.equal((await client(ctx, a).send('POST', `/api/classes/${classroom.id}/extra-help-follow`, { following: 'yes' })).status, 400);
  assert.equal((await client(ctx, a).send('POST', `/api/classes/${classroom.id}/extra-help-follow`, { following: true, extra: true })).status, 400);
  assert.equal(first.id.length > 0, true);
});

// ============================================================== preferences

test('preferences default off, validate exact booleans and keep student RSVP updates off', async (t) => {
  const ctx = await startApp(t);
  const { teacher, a } = await roster(ctx);
  const parent = await makeAccount(ctx, { role: 'parent' });
  const unverified = await makeAccount(ctx, { verified: false });

  for (const account of [a, teacher]) {
    const response = assertStatus(await client(ctx, account).get('/api/extra-help/preferences'), 200);
    assert.deepEqual(response.json, { item: { reminders: false, rsvpUpdates: false } });
  }

  const studentPartial = assertStatus(await client(ctx, a).send('PATCH', '/api/extra-help/preferences', { reminders: true }), 200);
  assert.deepEqual(studentPartial.json, { item: { reminders: true, rsvpUpdates: false } });
  assert.equal((await client(ctx, a).send('PATCH', '/api/extra-help/preferences', { rsvpUpdates: true })).status, 400);
  assert.equal((await client(ctx, a).send('PATCH', '/api/extra-help/preferences', { reminders: 'yes' })).status, 400);
  assert.equal((await client(ctx, a).send('PATCH', '/api/extra-help/preferences', { reminders: true, extra: false })).status, 400);
  assert.equal((await client(ctx, a).send('PATCH', '/api/extra-help/preferences', {})).status, 400);

  const teacherPrefs = assertStatus(await client(ctx, teacher).send('PATCH', '/api/extra-help/preferences', {
    reminders: true, rsvpUpdates: true
  }), 200);
  assert.deepEqual(teacherPrefs.json, { item: { reminders: true, rsvpUpdates: true } });

  for (const account of [parent, unverified]) {
    assert.equal((await client(ctx, account).get('/api/extra-help/preferences')).status, 403);
    assert.equal((await client(ctx, account).send('PATCH', '/api/extra-help/preferences', { reminders: true })).status, 403);
    assert.equal((await client(ctx, account).get('/api/extra-help/notifications')).status, 403);
  }
});

// ================================================================ reminders

test('reminders are deterministic and exist only in the 30 minutes before a scheduled start', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, a, b, outsider } = await roster(ctx);
  assertStatus(await client(ctx, a).send('PATCH', '/api/extra-help/preferences', { reminders: true }), 200);
  assertStatus(await client(ctx, b).send('PATCH', '/api/extra-help/preferences', { reminders: true }), 200);
  assertStatus(await client(ctx, teacher).send('PATCH', '/api/extra-help/preferences', { reminders: true }), 200);
  const followerOnly = await makeAccount(ctx, { displayName: 'Follower Only' });
  enroll(ctx, classroom, followerOnly);
  assertStatus(await client(ctx, followerOnly).send('PATCH', '/api/extra-help/preferences', { reminders: true }), 200);
  assertStatus(await client(ctx, followerOnly).send('POST', `/api/classes/${classroom.id}/extra-help-follow`, { following: true }), 200);

  const session = assertStatus(await client(ctx, teacher).send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody()), 200).json.item;
  assertStatus(await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true }), 200);
  const start = new Date(session.startsAt);

  const outside = exportFor(ctx, a, new Date(start.getTime() - 31 * 60 * 1000));
  assert.deepEqual(outside.filter((notice) => notice.kind === 'reminder'), []);
  const edge = exportFor(ctx, a, new Date(start.getTime() - 30 * 60 * 1000));
  const reminder = edge.find((notice) => notice.kind === 'reminder');
  assert.ok(reminder, 'exactly 30 minutes before is inside the window');
  assert.equal(reminder.sessionId, session.id);
  assert.equal(reminder.classId, classroom.id);
  assert.equal(reminder.expiresAt, session.startsAt);
  assert.match(reminder.id, /:v1:/);
  assert.equal(JSON.stringify(reminder).includes('Roster Name B'), false, 'no student identity in a reminder');

  const repeated = exportFor(ctx, a, new Date(start.getTime() - 10 * 60 * 1000));
  assert.equal(repeated.find((notice) => notice.kind === 'reminder').id, reminder.id, 'stable reminder id');
  assert.equal(exportFor(ctx, a, new Date(start.getTime() - 1)).filter((notice) => notice.kind === 'reminder').length, 1);
  assert.deepEqual(exportFor(ctx, a, start).filter((notice) => notice.kind === 'reminder'), []);
  assert.deepEqual(exportFor(ctx, a, new Date(start.getTime() + 60000)).filter((notice) => notice.kind === 'reminder'), []);

  assert.deepEqual(exportFor(ctx, b).filter((notice) => notice.kind === 'reminder'), [], 'no RSVP means no student reminder');
  assert.deepEqual(exportFor(ctx, outsider).filter((notice) => notice.kind === 'reminder'), [], 'no access means no reminder');
  assert.deepEqual(exportFor(ctx, followerOnly).filter((notice) => notice.kind === 'reminder'), [], 'following alone is not attending');

  const teacherReminder = exportFor(ctx, teacher, new Date(start.getTime() - 10 * 60 * 1000))
    .find((notice) => notice.kind === 'reminder');
  assert.ok(teacherReminder, 'teacher reminder for an owned session');
  assert.equal(teacherReminder.id.includes(teacher.user.id), true);
  assert.notEqual(teacherReminder.id, reminder.id);

  // Editing changes the deterministic version and removes the old window.
  const edited = assertStatus(await client(ctx, teacher).send('PATCH', `/api/extra-help/${session.id}`, {
    expectedVersion: 1,
    ...sessionBody({ date: futureNyDate(8), startTime: '16:00', endTime: '17:00' })
  }), 200).json.item;
  assert.deepEqual(exportFor(ctx, a, new Date(start.getTime() - 10 * 60 * 1000)).filter((notice) => notice.kind === 'reminder'), []);
  const newStart = new Date(edited.startsAt);
  const fresh = exportFor(ctx, a, new Date(newStart.getTime() - 5 * 60 * 1000)).find((notice) => notice.kind === 'reminder');
  assert.ok(fresh);
  assert.match(fresh.id, /:v2:/);
});

// ================================================================== notices

test('publishes one notice per follower, change/cancel notices to followers and RSVPs, and hides revoked content', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, a, b, outsider } = await roster(ctx);
  const teacherClient = client(ctx, teacher);
  assertStatus(await client(ctx, a).send('POST', `/api/classes/${classroom.id}/extra-help-follow`, { following: true }), 200);

  const session = assertStatus(await teacherClient.send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody()), 200).json.item;
  assert.deepEqual(exportFor(ctx, a).map((notice) => notice.kind), ['published']);
  assert.deepEqual(exportFor(ctx, b), []);
  assert.deepEqual(exportFor(ctx, outsider), []);

  assertStatus(await client(ctx, b).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true }), 200);
  assertStatus(await teacherClient.send('PATCH', `/api/extra-help/${session.id}`, {
    expectedVersion: 1, ...sessionBody({ title: 'Moved review', startTime: '16:00', endTime: '17:00' })
  }), 200);
  assert.deepEqual(exportFor(ctx, a).map((notice) => notice.kind), ['changed', 'published']);
  assert.deepEqual(exportFor(ctx, b).map((notice) => notice.kind), ['changed']);
  assert.deepEqual(exportFor(ctx, outsider), []);

  assertStatus(await teacherClient.send('POST', `/api/extra-help/${session.id}/cancel`, { expectedVersion: 2 }), 200);
  assert.deepEqual(exportFor(ctx, a).map((notice) => notice.kind), ['cancelled', 'changed', 'published']);
  assert.deepEqual(exportFor(ctx, b).map((notice) => notice.kind), ['cancelled', 'changed']);
  for (const notice of [...exportFor(ctx, a), ...exportFor(ctx, b)]) {
    assert.equal(JSON.stringify(notice).includes('Roster Name B'), false);
    assert.equal(JSON.stringify(notice).includes('Roster Name A'), false);
    assert.equal(Object.hasOwn(notice, 'userId'), false);
    assert.deepEqual(Object.keys(notice).sort(), [
      'classId', 'createdAt', 'expiresAt', 'id', 'kind', 'sessionId', 'text', 'title'
    ]);
  }

  const beforeRetry = ctx.app.store.list('extraHelpNotices').length;
  assertStatus(await teacherClient.send('POST', `/api/extra-help/${session.id}/cancel`, { expectedVersion: 2 }), 200);
  assert.equal(ctx.app.store.list('extraHelpNotices').length, beforeRetry, 'cancellation retry adds no notices');

  // Expired notices are not returned.
  ctx.app.store.put('extraHelpNotices', {
    id: `expired:${a.user.id}`,
    userId: a.user.id,
    sessionId: session.id,
    classId: classroom.id,
    kind: 'published',
    title: 'Old extra help',
    text: 'This should expire.',
    createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString(),
    expiresAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString()
  });
  assert.equal(exportFor(ctx, a).some((notice) => notice.id.startsWith('expired:')), false);

  revoke(ctx, classroom, a);
  assert.deepEqual(exportFor(ctx, a), []);
  assert.deepEqual(await notificationsFor(ctx, a), []);
  revoke(ctx, classroom, b);
  assert.deepEqual(exportFor(ctx, b), []);
});

test('teacher RSVP updates stay off by default, then notify once per transition and never to students', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, a, b } = await roster(ctx);
  const teacherClient = client(ctx, teacher);
  const session = assertStatus(await teacherClient.send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody()), 200).json.item;

  assertStatus(await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true }), 200);
  assert.deepEqual(exportFor(ctx, teacher).filter((notice) => notice.kind === 'rsvp'), [], 'default off');

  assertStatus(await teacherClient.send('PATCH', '/api/extra-help/preferences', { rsvpUpdates: true }), 200);
  assertStatus(await client(ctx, b).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true }), 200);
  const first = exportFor(ctx, teacher).filter((notice) => notice.kind === 'rsvp');
  assert.equal(first.length, 1);
  assert.match(first[0].text, /Roster Name B/);
  assert.equal(first[0].sessionId, session.id);

  const before = ctx.app.store.list('extraHelpNotices').length;
  assertStatus(await client(ctx, b).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true }), 200);
  assert.equal(ctx.app.store.list('extraHelpNotices').length, before, 'idempotent retry adds no RSVP notice');

  assertStatus(await client(ctx, b).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: false }), 200);
  const afterWithdraw = exportFor(ctx, teacher).filter((notice) => notice.kind === 'rsvp');
  assert.equal(afterWithdraw.length, 2);
  assert.ok(afterWithdraw.some((notice) => /withdrew/.test(notice.text) && /Roster Name B/.test(notice.text)));

  assert.equal(exportFor(ctx, a).filter((notice) => notice.kind === 'rsvp').length, 0, 'students never receive teacher RSVP notices');
  assert.deepEqual(exportFor(ctx, b).filter((notice) => notice.kind === 'rsvp'), []);

  assertStatus(await teacherClient.send('PATCH', '/api/extra-help/preferences', { rsvpUpdates: false }), 200);
  assert.deepEqual(exportFor(ctx, teacher).filter((notice) => notice.kind === 'rsvp'), [], 'opt-out hides current RSVP notices');
});

test('the notifications endpoint returns exactly extraHelpNotifications for the same user', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, a } = await roster(ctx);
  assertStatus(await client(ctx, a).send('POST', `/api/classes/${classroom.id}/extra-help-follow`, { following: true }), 200);
  const session = assertStatus(await client(ctx, teacher).send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody()), 200).json.item;
  assertStatus(await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true }), 200);
  assertStatus(await client(ctx, teacher).send('PATCH', `/api/extra-help/${session.id}`, {
    expectedVersion: 1, ...sessionBody({ title: 'Changed title', note: 'New note' })
  }), 200);

  const viaHttp = await notificationsFor(ctx, a);
  const direct = exportFor(ctx, a);
  assert.deepEqual(viaHttp, direct);
  const teacherHttp = await notificationsFor(ctx, teacher);
  assert.deepEqual(teacherHttp, exportFor(ctx, teacher));
});

// ================================================= revocation and withdrawal

test('a student may withdraw after access revocation without learning the session again', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, a } = await roster(ctx);
  const session = assertStatus(await client(ctx, teacher).send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody()), 200).json.item;
  assertStatus(await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true }), 200);

  revoke(ctx, classroom, a);
  const list = assertStatus(await client(ctx, a).get('/api/extra-help'), 200);
  assert.deepEqual(list.json.items, []);
  const blocked = await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true });
  assert.equal(blocked.status, 403, blocked.text);

  const withdrawn = assertStatus(await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: false }), 200);
  assert.deepEqual(withdrawn.json, { item: null, attending: false });
  const retry = assertStatus(await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: false }), 200);
  assert.deepEqual(retry.json, { item: null, attending: false });

  assert.equal(ctx.app.store.list('extraHelpRsvps')[0].active, false);
  const attendees = assertStatus(await client(ctx, teacher).get(`/api/extra-help/${session.id}/attendees`), 200);
  assert.equal(attendees.json.count, 0);
  assert.deepEqual(exportFor(ctx, a), []);

  // Restoring access does not resurrect the old RSVP; a fresh RSVP is explicit.
  enroll(ctx, classroom, a);
  const restored = assertStatus(await client(ctx, a).get('/api/extra-help'), 200);
  assert.equal(restored.json.items[0].myRsvp, false);
  assertStatus(await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true }), 200);
  assert.equal((await client(ctx, teacher).get(`/api/extra-help/${session.id}/attendees`)).json.count, 1);
});

test('attendee names and notices revalidate teacher verification, class ownership, archive state and campus', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, a, b } = await roster(ctx);
  const teacherClient = client(ctx, teacher);
  const session = assertStatus(await teacherClient.send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody()), 200).json.item;
  assertStatus(await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true }), 200);
  assertStatus(await client(ctx, b).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true }), 200);
  assertStatus(await teacherClient.send('PATCH', '/api/extra-help/preferences', { rsvpUpdates: true }), 200);

  revoke(ctx, classroom, b);
  const attendees = assertStatus(await teacherClient.get(`/api/extra-help/${session.id}/attendees`), 200);
  assert.deepEqual(attendees.json.items, [{ id: a.user.id, displayName: 'Roster Name A' }]);
  assert.equal(attendees.json.count, 1, 'revoked membership leaves the roster');

  ctx.app.store.put('users', { ...ctx.app.store.get('users', teacher.user.id), verified: false });
  assert.equal((await client(ctx, teacher).get(`/api/extra-help/${session.id}/attendees`)).status, 403);
  assert.equal((await client(ctx, teacher).send('PATCH', `/api/extra-help/${session.id}`, {
    expectedVersion: 1, ...sessionBody({ title: 'Nope' })
  })).status, 403);
  assert.equal((await client(ctx, teacher).send('POST', `/api/extra-help/${session.id}/cancel`, { expectedVersion: 1 })).status, 403);
  assert.equal((await client(ctx, teacher).get('/api/extra-help/notifications')).status, 403);
  assert.deepEqual(exportFor(ctx, teacher), []);

  // Restore verification, then move the teacher to another campus.
  ctx.app.store.put('users', { ...ctx.app.store.get('users', teacher.user.id), verified: true, campus: 'rdms' });
  assert.equal((await client(ctx, teacher).get('/api/extra-help')).status, 200);
  assert.deepEqual((await client(ctx, teacher).get('/api/extra-help')).json.items, [], 'campus is revalidated');
  assert.equal((await client(ctx, teacher).get(`/api/extra-help/${session.id}/attendees`)).status, 403);

  // Restore campus and archive the class.
  ctx.app.store.put('users', { ...ctx.app.store.get('users', teacher.user.id), campus: 'rdhs' });
  ctx.app.store.put('classes', { ...ctx.app.store.get('classes', classroom.id), archived: true });
  assert.deepEqual(exportFor(ctx, teacher), []);
  assert.equal((await client(ctx, teacher).get(`/api/extra-help/${session.id}/attendees`)).status, 403);
  const studentList = assertStatus(await client(ctx, a).get('/api/extra-help'), 200);
  assert.deepEqual(studentList.json.items, []);
});

// ============================================================== persistence

test('sessions, RSVPs, follows, preferences and notices survive a real SQLite restart', async (t) => {
  const dbPath = tempDb();
  const first = await startApp(t, { dbPath });
  const { teacher, classroom, a } = await roster(first);
  assertStatus(await client(first, a).send('POST', `/api/classes/${classroom.id}/extra-help-follow`, { following: true }), 200);
  assertStatus(await client(first, a).send('PATCH', '/api/extra-help/preferences', { reminders: true }), 200);
  const session = assertStatus(await client(first, teacher).send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody()), 200).json.item;
  assertStatus(await client(first, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true }), 200);
  const notices = exportFor(first, a);
  assert.equal(notices.length >= 1, true);
  await first.close();

  const second = await startApp(t, { dbPath });
  const aAgain = await login(second, a.user.username);
  const teacherAgain = await login(second, teacher.user.username);
  const list = assertStatus(await client(second, { ...a, ...aAgain }).get('/api/extra-help'), 200);
  assert.equal(list.json.items.length, 1);
  assert.equal(list.json.items[0].id, session.id);
  assert.equal(list.json.items[0].myRsvp, true);
  assert.deepEqual(list.json.follows[0], { classId: classroom.id, following: true });
  assert.deepEqual(list.json.preferences, { reminders: true, rsvpUpdates: false });
  assert.deepEqual(await notificationsFor(second, { ...a, ...aAgain }), notices);
  const attendees = assertStatus(await client(second, { ...teacher, ...teacherAgain }).get(`/api/extra-help/${session.id}/attendees`), 200);
  assert.equal(attendees.json.count, 1);
});

test('in-app notices work through the composed community app with no VAPID configuration', async (t) => {
  const ctx = await startApp(t, { community: true });
  const config = assertStatus(await rawRequest(ctx.base, '/api/config'), 200);
  assert.equal(config.json.capabilities.push, true);
  assert.equal(config.json.capabilities.pushConfigured, false, 'no VAPID keys are configured');

  const { teacher, classroom, a } = await roster(ctx);
  assertStatus(await client(ctx, a).send('POST', `/api/classes/${classroom.id}/extra-help-follow`, { following: true }), 200);
  const session = assertStatus(await client(ctx, teacher).send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody()), 200).json.item;
  assertStatus(await client(ctx, a).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true }), 200);
  const items = await notificationsFor(ctx, a);
  assert.equal(items.some((notice) => notice.kind === 'published'), true);
  assert.equal(items.some((notice) => notice.kind === 'rsvp'), false);
});

// ================================================================= limits

test('bounds oversized session lists and documents truncation only when it happens', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom } = await roster(ctx);
  const now = Date.now();
  for (let index = 0; index < 55; index += 1) {
    seedSessionRow(ctx, {
      classroom,
      teacher,
      startsAt: new Date(now + (index + 1) * 60 * 60 * 1000),
      title: `Session ${index}`
    });
  }
  const teacherClient = client(ctx, teacher);
  const full = assertStatus(await teacherClient.get('/api/extra-help'), 200);
  assert.equal(full.json.items.length, 50);
  assert.equal(full.json.truncated, true);
  assert.equal(full.json.limit, 50);
  assert.equal(full.json.items[0].title, 'Session 0');
  assert.equal(full.json.items[49].title, 'Session 49');

  const student = await makeAccount(ctx);
  enroll(ctx, classroom, student);
  // The student has no sessions of their own yet, but the same bound applies.
  const studentList = assertStatus(await client(ctx, student).get('/api/extra-help'), 200);
  assert.equal(studentList.json.items.length, 50);
  assert.equal(studentList.json.truncated, true);

  const small = await makeAccount(ctx, { role: 'teacher' });
  const smallClass = seedClass(ctx, small, { title: 'Small class', code: 'SMALL234' });
  seedSessionRow(ctx, { classroom: smallClass, teacher: small, startsAt: new Date(now + 60 * 60 * 1000) });
  const smallList = assertStatus(await client(ctx, small).get('/api/extra-help'), 200);
  assert.equal(smallList.json.items.length, 1);
  assert.equal(Object.hasOwn(smallList.json, 'truncated'), false);
  assert.equal(Object.hasOwn(smallList.json, 'limit'), false);
});

// ============================================================ missing detail

test('unknown session ids return 404 and invalid expectedVersion types are rejected', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, a } = await roster(ctx);
  const teacherClient = client(ctx, teacher);
  const ghost = randomUUID();
  assert.equal((await teacherClient.get(`/api/extra-help/${ghost}/attendees`)).status, 404);
  assert.equal((await teacherClient.send('PATCH', `/api/extra-help/${ghost}`, {
    expectedVersion: 1, ...sessionBody()
  })).status, 404);
  assert.equal((await teacherClient.send('POST', `/api/extra-help/${ghost}/cancel`, { expectedVersion: 1 })).status, 404);
  assert.equal((await client(ctx, a).send('POST', `/api/extra-help/${ghost}/rsvp`, { attending: true })).status, 404);

  const session = assertStatus(await teacherClient.send('POST', `/api/classes/${classroom.id}/extra-help`, sessionBody()), 200).json.item;
  for (const value of ['1', true, null, 1.5, 0]) {
    const response = await teacherClient.send('PATCH', `/api/extra-help/${session.id}`, {
      expectedVersion: value, ...sessionBody()
    });
    assert.equal(response.status, 400, `expectedVersion ${JSON.stringify(value)}`);
  }
});
