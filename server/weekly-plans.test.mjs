// Real HTTP + real SQLite tests for weekly-plan publish/read.
//
// Scope: reviewed owner-only publication of plan items, student read projection
// with private source removed, linked writes into the existing homework and
// extra-help models, immutable item mapping, version conflicts and revision
// conflict detection. Every account, class and document here is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';

import { createUser } from './core.mjs';
import { createCommunityApp } from './app.mjs';

const PASSWORD = 'correct horse 9';
const tempDirs = [];
let usernameCounter = 0;

process.on('exit', () => {
  for (const dir of tempDirs) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

function tempDb() {
  const dir = mkdtempSync(joinPath(tmpdir(), 'study-desk-weekly-plans-'));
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

async function startApp(t, { dbPath = ':memory:' } = {}) {
  const app = createCommunityApp({ dbPath, push: { publicKey: '', privateKey: '', subject: '' } });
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
    send: (method, path, body, headers = {}) => rawRequest(ctx.base, path, {
      method,
      body,
      headers: { cookie: session.cookie, 'x-csrf-token': session.csrf, ...headers }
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
    timeZone: 'America/New_York',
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

function addDays(dateOnly, days) {
  const [year, month, day] = dateOnly.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** The next calendar Monday, always at least one day in the future. */
function upcomingMonday() {
  const now = new Date();
  now.setUTCHours(12, 0, 0, 0);
  let delta = (1 - now.getUTCDay() + 7) % 7;
  if (delta === 0) delta = 7;
  now.setUTCDate(now.getUTCDate() + delta);
  return now.toISOString().slice(0, 10);
}

function planPath(classId, weekStart) {
  return `/api/classes/${classId}/weekly-plans/${weekStart}`;
}

function source(label = 'Week 12 page', excerpt = 'Homework: Practice problems 1-12 due Tuesday.') {
  return { label, excerpt };
}

function assignmentItem(weekStart, overrides = {}) {
  return {
    id: 'hw-practice',
    kind: 'assignment',
    title: 'Practice problems 1-12',
    date: addDays(weekStart, 1),
    time: '23:59',
    endTime: null,
    location: '',
    source: source(),
    ...overrides
  };
}

function assessmentItem(weekStart, overrides = {}) {
  return {
    id: 'quiz-ratios',
    kind: 'assessment',
    title: 'Ratios quiz',
    date: addDays(weekStart, 3),
    time: '09:00',
    endTime: null,
    location: 'Room 12',
    source: source('Week 12 page', 'Quiz on ratios announced for Thursday.'),
    ...overrides
  };
}

function extraHelpItem(weekStart, overrides = {}) {
  return {
    id: 'eh-ratios',
    kind: 'extra-help',
    title: 'Ratio review session',
    date: addDays(weekStart, 1),
    time: '15:00',
    endTime: '16:00',
    location: 'Room 210',
    source: source('Week 12 page', 'Extra help Tuesday 3:00-4:00 in Room 210.'),
    ...overrides
  };
}

function topicItem(overrides = {}) {
  return {
    id: 'topic-ratios',
    kind: 'topic',
    title: 'Ratios and rates',
    date: null,
    time: null,
    endTime: null,
    location: '',
    source: source('Week 12 page', 'This week we study ratios and rates.'),
    ...overrides
  };
}

function publishBody(items, expectedVersion = 0, extra = {}) {
  return { expectedVersion, reviewed: true, items, ...extra };
}

async function setupClass(ctx) {
  const teacher = await makeAccount(ctx, { role: 'teacher', displayName: 'Ms. Rivera' });
  const classroom = seedClass(ctx, teacher);
  const student = await makeAccount(ctx, { displayName: 'Student One' });
  enroll(ctx, classroom, student);
  return { teacher, classroom, student, weekStart: upcomingMonday() };
}

// -------------------------------------------------------------- happy path

test('owner publishes all four kinds, creates linked records and students read a redacted plan', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, student } = await setupClass(ctx);
  const weekStart = upcomingMonday();
  const items = [
    assignmentItem(weekStart),
    assessmentItem(weekStart),
    topicItem(),
    extraHelpItem(weekStart)
  ];

  const published = assertStatus(await client(ctx, teacher).send(
    'PUT', planPath(classroom.id, weekStart), publishBody(items)
  ), 200, 'publish');
  const plan = published.json.item;
  assert.equal(plan.version, 1);
  assert.equal(plan.classId, classroom.id);
  assert.equal(plan.weekStart, weekStart);
  assert.equal(plan.classTitle, 'Algebra 2');
  assert.equal(plan.items.length, 4);
  assert.ok(plan.publishedAt);

  const byId = Object.fromEntries(plan.items.map((item) => [item.id, item]));
  assert.ok(byId['hw-practice'].assignmentId, 'assignment links to real homework');
  assert.equal(byId['quiz-ratios'].assignmentId, undefined, 'assessment is not invented homework');
  assert.equal(byId['topic-ratios'].assignmentId, undefined);
  assert.ok(byId['eh-ratios'].extraHelpId, 'extra-help links to real session');
  assert.equal(byId['hw-practice'].source.excerpt, 'Homework: Practice problems 1-12 due Tuesday.');

  const teacherRead = assertStatus(await client(ctx, teacher).get(planPath(classroom.id, weekStart)), 200);
  assert.equal(teacherRead.json.item.items[0].source.label, 'Week 12 page');

  const studentRead = assertStatus(await client(ctx, student).get(planPath(classroom.id, weekStart)), 200);
  for (const item of studentRead.json.item.items) {
    assert.equal(Object.hasOwn(item, 'source'), false, 'student projection omits source');
  }
  assert.equal(JSON.stringify(studentRead.json).includes('Week 12 page'), false);
  assert.equal(JSON.stringify(studentRead.json).includes('Homework: Practice problems'), false);
  assert.equal(studentRead.json.item.items.length, 4);

  // Existing homework panel exposes the real assignment only, not assessments/topics.
  const homework = assertStatus(await client(ctx, student).get(`/api/homework?classId=${classroom.id}`), 200);
  const homeworkTitles = homework.json.items.map((entry) => entry.title);
  assert.deepEqual(homeworkTitles, ['Practice problems 1-12']);
  const homeworkItem = homework.json.items[0];
  assert.equal(homeworkItem.id, byId['hw-practice'].assignmentId);
  assert.equal(homeworkItem.dueDate, addDays(weekStart, 1));
  assert.equal(homeworkItem.dueTime, '23:59');
  assert.equal(homeworkItem.source, 'teacher');

  // An authorised linked parent sees the same real assignment in the existing
  // family homework view; the weekly-plan API itself stays owner/student only.
  const parent = await makeAccount(ctx, { role: 'parent', displayName: 'Linked Parent' });
  ctx.app.store.put('familyLinks', {
    id: randomUUID(),
    parentId: parent.user.id,
    childId: student.user.id,
    status: 'approved',
    requestedAt: new Date().toISOString()
  });
  const familyHomework = assertStatus(await client(ctx, parent).get(
    `/api/family/children/${student.user.id}/homework`
  ), 200);
  assert.ok(familyHomework.json.items.some((entry) => entry.id === homeworkItem.id));

  // Existing extra-help panel exposes the real future session and RSVP works.
  const extraHelp = assertStatus(await client(ctx, student).get('/api/extra-help'), 200);
  const session = extraHelp.json.items.find((entry) => entry.id === byId['eh-ratios'].extraHelpId);
  assert.ok(session, 'published session is listed');
  assert.equal(session.title, 'Ratio review session');
  assert.equal(session.date, addDays(weekStart, 1));
  assert.equal(session.startTime, '15:00');
  assert.equal(session.endTime, '16:00');
  assert.equal(session.location, 'Room 210');
  assertStatus(await client(ctx, student).send('POST', `/api/extra-help/${session.id}/rsvp`, { attending: true }), 200);

  // Plan list summaries are viewer-scoped and do not include source.
  const listed = assertStatus(await client(ctx, student).get('/api/weekly-plans'), 200);
  assert.equal(listed.json.items.length, 1);
  assert.deepEqual(Object.keys(listed.json.items[0]).sort(), [
    'classId', 'classTitle', 'itemCount', 'publishedAt', 'version', 'weekStart'
  ]);
  assert.equal(listed.json.items[0].itemCount, 4);
  assert.equal(JSON.stringify(listed.json).includes('Week 12 page'), false);

  const teacherList = assertStatus(await client(ctx, teacher).get('/api/weekly-plans'), 200);
  assert.equal(teacherList.json.items.length, 1);
  assert.equal(teacherList.json.items[0].classId, classroom.id);

  // No plan for another eligible-class week is an explicit null, not 404 or fake data.
  const empty = assertStatus(await client(ctx, teacher).get(planPath(classroom.id, addDays(weekStart, 7))), 200);
  assert.equal(empty.json.item, null);
});

test('authorization is owner-teacher write, approved-student read; cross-class and other roles denied', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, student, weekStart } = await setupClass(ctx);
  const otherTeacher = await makeAccount(ctx, { role: 'teacher', displayName: 'Mr. Other' });
  const outsider = await makeAccount(ctx, { displayName: 'Outsider Student' });
  const parent = await makeAccount(ctx, { role: 'parent', displayName: 'Parent' });
  const admin = await makeAccount(ctx, { role: 'admin', displayName: 'Admin' });
  const path = planPath(classroom.id, weekStart);

  assertStatus(await client(ctx, teacher).send('PUT', path, publishBody([assignmentItem(weekStart)])), 200);

  assertStatus(await client(ctx, student).get(path), 200);
  assertStatus(await client(ctx, otherTeacher).get(path), 403);
  assertStatus(await client(ctx, otherTeacher).send('PUT', path, publishBody([topicItem()])), 403);
  assertStatus(await client(ctx, outsider).get(path), 403);
  assertStatus(await client(ctx, outsider).get('/api/weekly-plans'), 200);
  assert.equal((await client(ctx, outsider).get('/api/weekly-plans')).json.items.length, 0);
  assertStatus(await client(ctx, student).send('PUT', path, publishBody([topicItem()])), 403);
  assertStatus(await client(ctx, parent).get(path), 403);
  assertStatus(await client(ctx, parent).get('/api/weekly-plans'), 403);
  assertStatus(await client(ctx, admin).get(path), 403);
  assertStatus(await client(ctx, admin).get('/api/weekly-plans'), 403);

  const anonymous = await rawRequest(ctx.base, path);
  assert.equal(anonymous.status, 401);

  // CSRF is required for the mutation, even with a valid owner session.
  const noCsrf = await rawRequest(ctx.base, path, {
    method: 'PUT', body: publishBody([topicItem()]), headers: { cookie: teacher.cookie }
  });
  assertStatus(noCsrf, 403, 'missing csrf');
});

test('revoked membership and revoked class ownership immediately stop reads and writes', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, student } = await setupClass(ctx);
  const weekStart = upcomingMonday();
  const path = planPath(classroom.id, weekStart);
  assertStatus(await client(ctx, teacher).send('PUT', path, publishBody([assignmentItem(weekStart)])), 200);

  const membership = ctx.app.store.get('memberships', `${classroom.id}:${student.user.id}`);
  ctx.app.store.put('memberships', { ...membership, status: 'removed' });
  assertStatus(await client(ctx, student).get(path), 403);
  const afterRemoval = assertStatus(await client(ctx, student).get('/api/weekly-plans'), 200);
  assert.equal(afterRemoval.json.items.length, 0);
  ctx.app.store.put('memberships', membership);
  assertStatus(await client(ctx, student).get(path), 200);

  const newOwner = await makeAccount(ctx, { role: 'teacher', displayName: 'New Owner' });
  ctx.app.store.put('classes', { ...classroom, teacherId: newOwner.user.id });
  assertStatus(await client(ctx, teacher).get(path), 403);
  assertStatus(await client(ctx, teacher).send('PUT', path, publishBody([topicItem()])), 403);
  const newOwnerRead = assertStatus(await client(ctx, newOwner).get(path), 200);
  assert.ok(newOwnerRead.json.item.items[0].source, 'the current owner sees source');
  assertStatus(await client(ctx, student).get(path), 200);

  // An owner whose account is no longer verified cannot grant students access.
  const ownerRecord = ctx.app.store.get('users', newOwner.user.id);
  ctx.app.store.put('users', { ...ownerRecord, verified: false });
  assertStatus(await client(ctx, student).get(path), 403);
  const hidden = assertStatus(await client(ctx, student).get('/api/weekly-plans'), 200);
  assert.equal(hidden.json.items.length, 0);
  assertStatus(await client(ctx, newOwner).get(path), 403);

  ctx.app.store.put('users', ownerRecord);
  const archived = ctx.app.store.get('classes', classroom.id);
  ctx.app.store.put('classes', { ...archived, archived: true });
  assertStatus(await client(ctx, student).get(path), 403);
  assertStatus(await client(ctx, newOwner).get(path), 403);
});

test('reviewed gate, exact body shape, dates, types and unresolved items are rejected', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom } = await setupClass(ctx);
  const weekStart = upcomingMonday();
  const path = planPath(classroom.id, weekStart);
  const send = (body) => client(ctx, teacher).send('PUT', path, body);

  await t.test('reviewed must be exactly true and present', async () => {
    const missing = { expectedVersion: 0, items: [] };
    assertStatus(await send(missing), 400);
    assertStatus(await send({ ...missing, reviewed: false }), 400);
    assertStatus(await send({ ...missing, reviewed: 'true' }), 400);
  });

  await t.test('unknown fields at the body and item level are rejected', async () => {
    assertStatus(await send({ ...publishBody([topicItem()]), publishedAt: '2026-01-01' }), 400);
    assertStatus(await send(publishBody([{ ...topicItem(), included: true }])), 400);
    assertStatus(await send(publishBody([{ ...topicItem(), warnings: [] }])), 400);
    assertStatus(await send(publishBody([{ ...topicItem(), source: { ...source(), extra: 'x' } }])), 400);
  });

  await t.test('expectedVersion is a non-negative integer', async () => {
    assertStatus(await send({ expectedVersion: -1, reviewed: true, items: [] }), 400);
    assertStatus(await send({ expectedVersion: '0', reviewed: true, items: [] }), 400);
    assertStatus(await send({ expectedVersion: 0.5, reviewed: true, items: [] }), 400);
  });

  await t.test('weekStart must be a real Monday', async () => {
    assertStatus(await client(ctx, teacher).get(planPath(classroom.id, addDays(weekStart, 1))), 400);
    assertStatus(await client(ctx, teacher).get(planPath(classroom.id, '2026-02-30')), 400);
    assertStatus(await client(ctx, teacher).send('PUT',
      planPath(classroom.id, addDays(weekStart, 1)), publishBody([topicItem()])), 400);
  });

  await t.test('bad dates, times and missing required destinations are rejected', async () => {
    assertStatus(await send(publishBody([assignmentItem(weekStart, { date: null })])), 400);
    assertStatus(await send(publishBody([assignmentItem(weekStart, { date: '2026-02-30' })])), 400);
    assertStatus(await send(publishBody([assignmentItem(weekStart, { time: '25:00' })])), 400);
    assertStatus(await send(publishBody([extraHelpItem(weekStart, { time: null })])), 400);
    assertStatus(await send(publishBody([extraHelpItem(weekStart, { endTime: null })])), 400);
    assertStatus(await send(publishBody([extraHelpItem(weekStart, { location: '' })])), 400);
    assertStatus(await send(publishBody([extraHelpItem(weekStart, { date: null })])), 400);
    assertStatus(await send(publishBody([extraHelpItem(weekStart, { endTime: '14:00' })])), 400);
    assertStatus(await send(publishBody([topicItem({ time: '09:00' })])), 400);
    assertStatus(await send(publishBody([topicItem({ endTime: '10:00', time: null })])), 400);
  });

  await t.test('string bounds, duplicate ids and the 50-item cap are enforced', async () => {
    assertStatus(await send(publishBody([topicItem({ id: 'x'.repeat(81) })])), 400);
    assertStatus(await send(publishBody([topicItem({ title: 'x'.repeat(121) })])), 400);
    assertStatus(await send(publishBody([topicItem({ location: 'x'.repeat(161) })])), 400);
    assertStatus(await send(publishBody([topicItem({ source: source('x'.repeat(121)) })])), 400);
    assertStatus(await send(publishBody([topicItem({ source: source('Page', 'x'.repeat(1001)) })])), 400);
    assertStatus(await send(publishBody([topicItem({ source: null })])), 400);
    assertStatus(await send(publishBody([topicItem({ id: 42 })])), 400);
    assertStatus(await send(publishBody([topicItem({ title: { text: 'Ratios' } })])), 400);
    assertStatus(await send(publishBody([topicItem({ location: 5 })])), 400);
    assertStatus(await send(publishBody([topicItem({ source: { label: 3, excerpt: 'x' } })])), 400);
    assertStatus(await send(publishBody([topicItem({ source: { label: 'Page', excerpt: {} } })])), 400);
    assertStatus(await send(publishBody([topicItem(), topicItem()])), 400);
    assertStatus(await send(publishBody([topicItem({ kind: 'homework' })])), 400);
    assertStatus(await send(publishBody([topicItem({ title: '   ' })])), 400);
    const tooMany = Array.from({ length: 51 }, (_, index) => topicItem({ id: `topic-${index}` }));
    assertStatus(await send(publishBody(tooMany)), 400);
  });

  await t.test('nothing was written by any rejected attempt', async () => {
    assert.equal(ctx.app.store.list('weeklyPlans').length, 0);
    assert.equal(ctx.app.store.list('homework').length, 0);
    assert.equal(ctx.app.store.list('extraHelpSessions').length, 0);
    assert.equal(ctx.app.store.list('weeklyPlanLinks').length, 0);
  });
});

test('mixed valid/invalid batches fail before writes and leave no partial tasks', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom } = await setupClass(ctx);
  const weekStart = upcomingMonday();
  const path = planPath(classroom.id, weekStart);
  // -9 days is always before "today" in America/New_York, even in the hours
  // when the UTC date is already a Monday (weekStart would then be 7 days out).
  const pastDate = addDays(weekStart, -9);
  const pastExtra = extraHelpItem(weekStart, { date: pastDate, time: '15:00', endTime: '16:00' });

  const payload = publishBody([
    assignmentItem(weekStart, { id: 'valid-first' }),
    topicItem(),
    pastExtra
  ]);
  const rejected = await client(ctx, teacher).send('PUT', path, payload);
  assertStatus(rejected, 400);
  assert.match(rejected.json.error, /future|past/i);

  assert.equal(ctx.app.store.list('homework').length, 0, 'valid assignment is not partially created');
  assert.equal(ctx.app.store.list('extraHelpSessions').length, 0, 'no session is invented');
  assert.equal(ctx.app.store.list('weeklyPlans').length, 0, 'no plan row is written');
  assert.equal(ctx.app.store.list('weeklyPlanLinks').length, 0, 'no mapping row is written');
});

// ------------------------------------------------------- idempotency/version

test('identical republish is idempotent and stale versions conflict without duplicates', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, student } = await setupClass(ctx);
  const weekStart = upcomingMonday();
  const path = planPath(classroom.id, weekStart);
  const items = [assignmentItem(weekStart), extraHelpItem(weekStart)];
  const body = publishBody(items);

  const first = assertStatus(await client(ctx, teacher).send('PUT', path, body), 200);
  const firstItem = first.json.item;
  const assignmentId = firstItem.items[0].assignmentId;
  const sessionId = firstItem.items[1].extraHelpId;
  assert.equal(ctx.app.store.list('homework').length, 1);
  assert.equal(ctx.app.store.list('extraHelpSessions').length, 1);

  const retry = assertStatus(await client(ctx, teacher).send('PUT', path, publishBody(items, 1)), 200);
  assert.equal(retry.json.item.version, 1);
  assert.equal(retry.json.item.items[0].assignmentId, assignmentId);
  assert.equal(retry.json.item.items[1].extraHelpId, sessionId);
  assert.equal(ctx.app.store.list('homework').length, 1, 'no duplicate homework on retry');
  assert.equal(ctx.app.store.list('extraHelpSessions').length, 1, 'no duplicate session on retry');

  // Republishing identical content with a stale first-publish version conflicts.
  assertStatus(await client(ctx, teacher).send('PUT', path, body), 409);

  const changed = items.map((item, index) => (
    index === 0 ? { ...item, title: 'Changed title' } : item
  ));
  const stale = await client(ctx, teacher).send('PUT', path, publishBody(changed, 0));
  assertStatus(stale, 409);
  assert.match(stale.json.error, /changed|version|reload/i);
  const stillOne = assertStatus(await client(ctx, student).get(path), 200);
  assert.equal(stillOne.json.item.version, 1);
  assert.equal(stillOne.json.item.items[0].title, 'Practice problems 1-12');
  assert.equal(ctx.app.store.list('homework').length, 1);

  assertStatus(await client(ctx, teacher).send('PUT', path, publishBody(changed, 99)), 409);
  const updated = assertStatus(await client(ctx, teacher).send('PUT', path, publishBody(changed, 1)), 200);
  assert.equal(updated.json.item.version, 2);
  assert.equal(updated.json.item.items[0].assignmentId, assignmentId, 'stable mapping survives edit');
  const homework = assertStatus(await client(ctx, student).get(`/api/homework?classId=${classroom.id}`), 200);
  assert.equal(homework.json.items[0].title, 'Changed title');

  const repeatV2 = assertStatus(await client(ctx, teacher).send('PUT', path, publishBody(changed, 2)), 200);
  assert.equal(repeatV2.json.item.version, 2);
  assert.equal(ctx.app.store.list('homework').length, 1);
});

// ---------------------------------------------------------------- revisions

test('revision updates homework, warns on removed links, retains history and reuses exact matches', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, student } = await setupClass(ctx);
  const weekStart = upcomingMonday();
  const path = planPath(classroom.id, weekStart);
  const homeworkA = assignmentItem(weekStart, { id: 'hw-a', title: 'Problem set A' });
  const homeworkB = assignmentItem(weekStart, { id: 'hw-b', title: 'Problem set B', date: addDays(weekStart, 2) });
  const session = extraHelpItem(weekStart);
  const topic = topicItem();

  const first = assertStatus(await client(ctx, teacher).send(
    'PUT', path, publishBody([homeworkA, homeworkB, session, topic])
  ), 200);
  const ids = Object.fromEntries(first.json.item.items.map((item) => [item.id, item]));
  const assignmentA = ids['hw-a'].assignmentId;
  const assignmentB = ids['hw-b'].assignmentId;
  const sessionId = ids['eh-ratios'].extraHelpId;

  const revisedA = { ...homeworkA, title: 'Problem set A (revised)', date: addDays(weekStart, 3) };
  const second = assertStatus(await client(ctx, teacher).send(
    'PUT', path, publishBody([revisedA, topic], 1)
  ), 200);
  assert.equal(second.json.item.version, 2);
  assert.equal(second.json.item.items.length, 2);
  assert.equal(second.json.item.items[0].assignmentId, assignmentA);
  assert.equal(second.json.warnings.length, 2, 'one warning per removed linked destination');
  assert.ok(second.json.warnings.some((warning) => warning.includes('Problem set B')));
  assert.ok(second.json.warnings.some((warning) => warning.includes('Extra help')));
  assert.ok(second.json.warnings.every((warning) => !/deleted|cancelled successfully|synced/i.test(warning)));

  const homeworkRead = assertStatus(await client(ctx, student).get(`/api/homework?classId=${classroom.id}`), 200);
  assert.equal(homeworkRead.json.items.length, 2, 'removed items are not deleted from Homework');
  const a = homeworkRead.json.items.find((item) => item.id === assignmentA);
  const b = homeworkRead.json.items.find((item) => item.id === assignmentB);
  assert.equal(a.title, 'Problem set A (revised)');
  assert.equal(a.dueDate, addDays(weekStart, 3));
  assert.equal(b.title, 'Problem set B');

  const sessionRead = assertStatus(await client(ctx, student).get('/api/extra-help'), 200);
  assert.ok(sessionRead.json.items.some((item) => item.id === sessionId), 'removed session is not cancelled');

  const linkB = ctx.app.store.get('weeklyPlanLinks', `${classroom.id}:${weekStart}:hw-b`);
  assert.equal(linkB.active, false);
  assert.equal(linkB.assignmentId, assignmentB, 'historical linkage retained');
  assert.ok(linkB.removedAt);
  const linkEh = ctx.app.store.get('weeklyPlanLinks', `${classroom.id}:${weekStart}:eh-ratios`);
  assert.equal(linkEh.active, false);
  assert.equal(linkEh.extraHelpId, sessionId);

  // Re-adding the exact same items reuses the retained linkage and creates nothing.
  const third = assertStatus(await client(ctx, teacher).send(
    'PUT', path, publishBody([revisedA, homeworkB, session, topic], 2)
  ), 200);
  assert.equal(third.json.item.version, 3);
  assert.equal(third.json.item.items.find((item) => item.id === 'hw-b').assignmentId, assignmentB);
  assert.equal(third.json.item.items.find((item) => item.id === 'eh-ratios').extraHelpId, sessionId);
  assert.equal(ctx.app.store.list('homework').length, 2, 're-add did not duplicate homework');
  assert.equal(ctx.app.store.list('extraHelpSessions').length, 1, 're-add did not duplicate extra help');
  assert.equal(ctx.app.store.get('weeklyPlanLinks', `${classroom.id}:${weekStart}:hw-b`).active, true);

  // The plan remains readable as history without any source leak for the student.
  const history = assertStatus(await client(ctx, student).get(path), 200);
  assert.equal(history.json.item.version, 3);
  assert.equal(JSON.stringify(history.json).includes('Week 12 page'), false);
});

test('destination-panel edits are never silently overwritten', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, student } = await setupClass(ctx);
  const weekStart = upcomingMonday();
  const path = planPath(classroom.id, weekStart);
  const item = assignmentItem(weekStart);
  const first = assertStatus(await client(ctx, teacher).send('PUT', path, publishBody([item])), 200);
  const assignmentId = first.json.item.items[0].assignmentId;

  const edited = assertStatus(await client(ctx, teacher).send(
    'PATCH', `/api/homework/${assignmentId}`, { title: 'Edited directly in Homework' }
  ), 200);
  assert.equal(edited.json.item.title, 'Edited directly in Homework');

  const conflict = await client(ctx, teacher).send(
    'PUT', path, publishBody([
      assignmentItem(weekStart, { id: 'hw-unrelated-new', title: 'Unrelated new task' }),
      { ...item, title: 'Change from weekly plan' }
    ], 1)
  );
  assertStatus(conflict, 409);
  assert.equal(ctx.app.store.list('homework').length, 1, 'no earlier item is partially created');
  assert.match(conflict.json.error, /edit|changed|conflict/i);
  const planAfter = assertStatus(await client(ctx, teacher).get(path), 200);
  assert.equal(planAfter.json.item.version, 1, 'conflicted publish wrote no plan version');
  assert.equal(planAfter.json.item.items[0].title, 'Practice problems 1-12');
  const homework = assertStatus(await client(ctx, teacher).get(`/api/homework?classId=${classroom.id}`), 200);
  assert.equal(homework.json.items.length, 1);
  assert.equal(homework.json.items[0].title, 'Edited directly in Homework');

  // A plan change that leaves this linked item untouched reuses it without writing.
  const added = topicItem({ id: 'new-topic' });
  const ok = assertStatus(await client(ctx, teacher).send('PUT', path, publishBody([item, added], 1)), 200);
  assert.equal(ok.json.item.version, 2);
  const kept = assertStatus(await client(ctx, teacher).get(`/api/homework/${assignmentId}`), 200);
  assert.equal(kept.json.item.title, 'Edited directly in Homework');
  assert.equal(ctx.app.store.list('homework').length, 1);
  assertStatus(await client(ctx, student).get(path), 200);
});

test('linked extra-help edits are rejected before writes; past sessions are never invented', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom } = await setupClass(ctx);
  const weekStart = upcomingMonday();
  const path = planPath(classroom.id, weekStart);
  const session = extraHelpItem(weekStart);
  const first = assertStatus(await client(ctx, teacher).send('PUT', path, publishBody([session, topicItem()])), 200);
  const sessionId = first.json.item.items[0].extraHelpId;

  const changed = { ...session, time: '16:00', endTime: '17:00' };
  const rejected = await client(ctx, teacher).send(
    'PUT', path, publishBody([changed, topicItem()], 1)
  );
  assertStatus(rejected, 409);
  assert.match(rejected.json.error, /extra help|time|edit/i);
  const unchanged = assertStatus(await client(ctx, teacher).get(path), 200);
  assert.equal(unchanged.json.item.version, 1);
  assert.equal(ctx.app.store.get('extraHelpSessions', sessionId).startTime, '15:00');

  // Cancelling through the real destination panel makes the stale link explicit.
  assertStatus(await client(ctx, teacher).send('POST', `/api/extra-help/${sessionId}/cancel`, { expectedVersion: 1 }), 200);
  const staleLink = await client(ctx, teacher).send(
    'PUT', path, publishBody([session, topicItem({ title: 'Updated topic' })], 1)
  );
  assertStatus(staleLink, 409);
  assert.match(staleLink.json.error, /cancel|extra help|edit/i);
  const afterCancel = assertStatus(await client(ctx, teacher).get(path), 200);
  assert.equal(afterCancel.json.item.version, 1);
  assert.equal(ctx.app.store.list('extraHelpSessions').length, 1, 'no replacement session was invented');

  // Removing the item from the plan is allowed: warn, never cancel or delete.
  const removed = assertStatus(await client(ctx, teacher).send(
    'PUT', path, publishBody([topicItem({ title: 'Updated topic' })], 1)
  ), 200);
  assert.equal(removed.json.item.version, 2);
  assert.equal(removed.json.warnings.length, 1);
  assert.ok(removed.json.warnings[0].includes('Extra help'));
  assert.equal(ctx.app.store.get('extraHelpSessions', sessionId).status, 'cancelled');
});

test('revision does not delete student submissions or teacher feedback', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom, student } = await setupClass(ctx);
  const weekStart = upcomingMonday();
  const path = planPath(classroom.id, weekStart);
  const item = assignmentItem(weekStart);
  const first = assertStatus(await client(ctx, teacher).send('PUT', path, publishBody([item])), 200);
  const assignmentId = first.json.item.items[0].assignmentId;

  assertStatus(await client(ctx, student).send(
    'POST', `/api/homework/${assignmentId}/submissions`, { text: 'My worked answers' }
  ), 200);
  assertStatus(await client(ctx, teacher).send(
    'POST', `/api/homework/${assignmentId}/feedback`, {
      studentId: student.user.id, text: 'Good work, check question 4.'
    }
  ), 200);

  assertStatus(await client(ctx, teacher).send(
    'PUT', path, publishBody([{ ...item, title: 'Practice problems 1-12 (updated)' }], 1)
  ), 200);

  const submissions = assertStatus(await client(ctx, teacher).get(`/api/homework/${assignmentId}/submissions`), 200);
  assert.equal(submissions.json.items.length, 1);
  assert.equal(submissions.json.items[0].text, 'My worked answers');
  assert.equal(submissions.json.items[0].feedback.length, 1);
  assert.equal(submissions.json.items[0].feedback[0].text, 'Good work, check question 4.');
});

test('plan list is bounded and discloses truncation', async (t) => {
  const ctx = await startApp(t);
  const { teacher, classroom } = await setupClass(ctx);
  const firstMonday = upcomingMonday();
  for (let index = 0; index < 51; index += 1) {
    const weekStart = addDays(firstMonday, index * 7);
    const item = topicItem({ id: `topic-${index}`, title: `Topic ${index}` });
    assertStatus(await client(ctx, teacher).send(
      'PUT', planPath(classroom.id, weekStart), publishBody([item])
    ), 200, `week ${index}`);
  }
  const listed = assertStatus(await client(ctx, teacher).get('/api/weekly-plans'), 200);
  assert.equal(listed.json.items.length, 50);
  assert.equal(listed.json.truncated, true);
  assert.equal(listed.json.limit, 50);
});

test('published plan and linked records persist across a real server restart', async (t) => {
  const dbPath = tempDb();
  const first = await startApp(t, { dbPath });
  const teacher = await makeAccount(first, {
    role: 'teacher', displayName: 'Persist Teacher', username: 'persist.teacher'
  });
  const classroom = seedClass(first, teacher, { title: 'Persistent Algebra' });
  const student = await makeAccount(first, {
    displayName: 'Persist Student', username: 'persist.student'
  });
  enroll(first, classroom, student);
  const weekStart = upcomingMonday();
  const path = planPath(classroom.id, weekStart);
  const published = assertStatus(await client(first, teacher).send(
    'PUT', path, publishBody([assignmentItem(weekStart), extraHelpItem(weekStart)])
  ), 200);
  const assignmentId = published.json.item.items[0].assignmentId;
  const sessionId = published.json.item.items[1].extraHelpId;
  await first.close();

  const second = await startApp(t, { dbPath });
  const teacherAgain = await login(second, 'persist.teacher');
  const studentAgain = await login(second, 'persist.student');
  const plan = assertStatus(await client(second, studentAgain).get(path), 200);
  assert.equal(plan.json.item.version, 1);
  assert.equal(plan.json.item.classTitle, 'Persistent Algebra');
  assert.equal(plan.json.item.items.length, 2);
  assert.equal(plan.json.item.items[0].assignmentId, assignmentId);
  assert.equal(plan.json.item.items[1].extraHelpId, sessionId);
  assert.equal(JSON.stringify(plan.json).includes('Week 12 page'), false);

  const homework = assertStatus(await client(second, studentAgain).get(`/api/homework?classId=${classroom.id}`), 200);
  assert.equal(homework.json.items[0].id, assignmentId);
  const extraHelp = assertStatus(await client(second, studentAgain).get('/api/extra-help'), 200);
  assert.ok(extraHelp.json.items.some((item) => item.id === sessionId));
  const teacherPlan = assertStatus(await client(second, teacherAgain).get(path), 200);
  assert.ok(teacherPlan.json.item.items[0].source.excerpt);

  // The retained link is real persisted state: a revision after restart updates
  // the same destination instead of creating a second task/session.
  const revised = assertStatus(await client(second, teacherAgain).send(
    'PUT', path,
    publishBody([
      assignmentItem(weekStart, { title: 'Persisted revision' }),
      extraHelpItem(weekStart)
    ], 1)
  ), 200);
  assert.equal(revised.json.item.version, 2);
  assert.equal(revised.json.item.items[0].assignmentId, assignmentId);
  assert.equal(revised.json.item.items[1].extraHelpId, sessionId);
  assert.equal(second.app.store.list('homework').length, 1);
  assert.equal(second.app.store.list('extraHelpSessions').length, 1);
  const revisedRead = assertStatus(await client(second, studentAgain).get(`/api/homework?classId=${classroom.id}`), 200);
  assert.equal(revisedRead.json.items[0].title, 'Persisted revision');
});
