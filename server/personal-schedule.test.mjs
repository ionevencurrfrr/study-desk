// Real HTTP + real SQLite tests for a student's private confirmed schedule.
// These tests never use a real student record, image, password or OCR text.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';

import { createApp, createUser } from './core.mjs';
import { registerPersonalSchedule } from './personal-schedule.mjs';

const PASSWORD = 'correct horse 9';
const tempDirs = [];

function tempDb() {
  const dir = mkdtempSync(joinPath(tmpdir(), 'study-desk-personal-schedule-'));
  tempDirs.push(dir);
  return joinPath(dir, 'community.sqlite');
}

process.on('exit', () => {
  for (const dir of tempDirs) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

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

async function startApp(t, dbPath = ':memory:') {
  const app = createApp({ dbPath, register: [registerPersonalSchedule] });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => {
      if (!app.server.listening) return resolve();
      app.server.close(resolve);
    });
    try { app.store.close(); } catch { /* already closed */ }
  });
  return { app, base };
}

async function registerStudent(ctx, overrides = {}) {
  const body = {
    username: 'ana.lee', displayName: 'Ana Lee', password: PASSWORD,
    role: 'student', campus: 'rdhs', ageBand: '13-17', guardianConsent: true,
    ...overrides
  };
  const response = await rawRequest(ctx.base, '/api/auth/register', { method: 'POST', body });
  assert.equal(response.status, 200, response.text);
  return {
    user: response.json.user,
    cookie: cookieFrom(response),
    csrf: response.json.csrfToken
  };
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

function makeUser(ctx, { username, role, verified = true }) {
  return createUser(ctx.app.store, {
    username, displayName: username, password: PASSWORD, role,
    campus: 'rdhs', verified
  });
}

async function login(ctx, username) {
  const response = await rawRequest(ctx.base, '/api/auth/login', {
    method: 'POST', body: { username, password: PASSWORD }
  });
  assert.equal(response.status, 200, response.text);
  return { cookie: cookieFrom(response), csrf: response.json.csrfToken };
}

const NEW_ITEM = {
  status: 'new', slots: [], lunch: 'unknown', source: null, updatedAt: null
};

// ------------------------------------------------------- start state + access

test('a signed-in student starts with a new, empty schedule and GET writes no record', async (t) => {
  const ctx = await startApp(t);
  const student = await registerStudent(ctx);
  assert.equal(student.user.verified, false, 'signup accounts start unverified');

  const response = await client(ctx, student).get('/api/me/schedule');
  assert.equal(response.status, 200, response.text);
  assert.deepEqual(response.json, { item: NEW_ITEM });
  assert.equal(ctx.app.store.get('personalSchedules', student.user.id), null);
  assert.deepEqual(ctx.app.store.list('memberships'), []);
});

test('unauthenticated and non-student accounts cannot read the private schedule', async (t) => {
  const ctx = await startApp(t);
  const anonymous = await rawRequest(ctx.base, '/api/me/schedule');
  assert.equal(anonymous.status, 401);

  for (const role of ['teacher', 'parent']) {
    const user = makeUser(ctx, { username: `${role}.one`, role });
    const response = await client(ctx, await login(ctx, user.username)).get('/api/me/schedule');
    assert.equal(response.status, 403, role);
    assert.equal(response.json.error.includes('student'), true);
  }
  const admin = makeUser(ctx, { username: 'site.admin', role: 'admin' });
  assert.equal((await client(ctx, await login(ctx, admin.username)).get('/api/me/schedule')).status, 403);
});

// ------------------------------------------------------------- confirmed save

test('PUT saves a reviewed confirmed list privately without granting classroom membership', async (t) => {
  const ctx = await startApp(t);
  const student = await registerStudent(ctx);
  const slots = [
    { period: 3, title: '  Biology  ', teacher: 'Ms. Vega', room: 'B-12' },
    { period: 1, title: 'Algebra I' }
  ];

  const response = await client(ctx, student).send('PUT', '/api/me/schedule', {
    slots, lunch: 'second', source: 'manual', reviewed: true
  });
  assert.equal(response.status, 200, response.text);
  assert.equal(response.json.item.status, 'saved');
  assert.equal(response.json.item.lunch, 'second');
  assert.equal(response.json.item.source, 'manual');
  assert.equal(typeof response.json.item.updatedAt, 'string');
  assert.ok(Number.isFinite(Date.parse(response.json.item.updatedAt)));
  assert.deepEqual(response.json.item.slots, [
    { period: 1, title: 'Algebra I' },
    { period: 3, title: 'Biology', teacher: 'Ms. Vega', room: 'B-12' }
  ]);

  const record = ctx.app.store.get('personalSchedules', student.user.id);
  assert.ok(record, 'private record is keyed to the authenticated student id');
  assert.equal(record.id, student.user.id);
  assert.deepEqual(Object.keys(record).sort(), [
    'id', 'lunch', 'slots', 'source', 'status', 'updatedAt'
  ]);
  assert.equal(JSON.stringify(record).includes(student.user.username), false);
  assert.equal(JSON.stringify(record).includes(student.user.displayName), false);
  assert.deepEqual(ctx.app.store.list('memberships'), []);
  assert.deepEqual(ctx.app.store.list('classes'), []);
});

test('two students keep separate schedules and cannot read each other', async (t) => {
  const ctx = await startApp(t);
  const first = await registerStudent(ctx);
  const second = await registerStudent(ctx, { username: 'ben.ortiz', displayName: 'Ben Ortiz' });

  const saved = await client(ctx, first).send('PUT', '/api/me/schedule', {
    slots: [{ period: 2, title: 'Chemistry' }],
    lunch: 'first', source: 'manual', reviewed: true
  });
  assert.equal(saved.status, 200, saved.text);

  const secondBefore = await client(ctx, second).get('/api/me/schedule?userId=' + first.user.id);
  assert.equal(secondBefore.status, 200);
  assert.deepEqual(secondBefore.json.item, NEW_ITEM);

  const secondSaved = await client(ctx, second).send('PUT', '/api/me/schedule', {
    slots: [{ period: 5, title: 'Studio Art' }],
    lunch: 'unknown', source: 'screenshot', reviewed: true
  });
  assert.equal(secondSaved.status, 200, secondSaved.text);
  assert.equal(secondSaved.json.item.source, 'screenshot');

  const firstAgain = await client(ctx, first).get('/api/me/schedule');
  assert.deepEqual(firstAgain.json.item.slots, [{ period: 2, title: 'Chemistry' }]);
  assert.equal(firstAgain.json.item.lunch, 'first');
  const secondRecord = ctx.app.store.get('personalSchedules', second.user.id);
  assert.deepEqual(secondRecord.slots, [{ period: 5, title: 'Studio Art' }]);
  assert.equal(ctx.app.store.get('personalSchedules', first.user.id).slots[0].title, 'Chemistry');
});

test('schedule writes inherit CSRF protection and reject missing tokens', async (t) => {
  const ctx = await startApp(t);
  const student = await registerStudent(ctx);
  const body = {
    slots: [{ period: 1, title: 'English' }],
    lunch: 'unknown', source: 'manual', reviewed: true
  };

  const missing = await rawRequest(ctx.base, '/api/me/schedule', {
    method: 'PUT', body, headers: { cookie: student.cookie }
  });
  assert.equal(missing.status, 403);
  assert.equal(missing.json.error, 'Invalid CSRF token.');

  const wrong = await rawRequest(ctx.base, '/api/me/schedule', {
    method: 'PUT', body, headers: { cookie: student.cookie, 'x-csrf-token': 'not-the-token' }
  });
  assert.equal(wrong.status, 403);

  const stillNew = await client(ctx, student).get('/api/me/schedule');
  assert.deepEqual(stillNew.json.item, NEW_ITEM);
});

// ----------------------------------------------------------------- validation

function confirmedBody(overrides = {}) {
  return {
    slots: [{ period: 1, title: 'English' }],
    lunch: 'unknown',
    source: 'manual',
    reviewed: true,
    ...overrides
  };
}

test('PUT requires a true reviewed gate and every exact top-level field', async (t) => {
  const ctx = await startApp(t);
  const student = await registerStudent(ctx);
  const ana = client(ctx, student);

  const bodies = [
    confirmedBody({ reviewed: false }),
    confirmedBody({ reviewed: 'true' }),
    confirmedBody({ reviewed: 1 })
  ];
  const missingReviewed = confirmedBody();
  delete missingReviewed.reviewed;
  bodies.push(missingReviewed);
  for (const key of ['slots', 'lunch', 'source']) {
    const body = confirmedBody();
    delete body[key];
    bodies.push(body);
  }

  for (const body of bodies) {
    const response = await ana.send('PUT', '/api/me/schedule', body);
    assert.equal(response.status, 400, JSON.stringify(body) + ' -> ' + response.text);
  }
  assert.deepEqual((await ana.get('/api/me/schedule')).json.item, NEW_ITEM);
});

test('PUT rejects unknown fields and caller-supplied identity instead of storing them', async (t) => {
  const ctx = await startApp(t);
  const student = await registerStudent(ctx);
  const other = await registerStudent(ctx, { username: 'ben.ortiz', displayName: 'Ben Ortiz' });
  const ana = client(ctx, student);

  for (const key of [
    'userId', 'studentId', 'name', 'studentName', 'image', 'ocrText',
    'classId', 'membership', 'status', 'id'
  ]) {
    const response = await ana.send('PUT', '/api/me/schedule', confirmedBody({ [key]: 'injected' }));
    assert.equal(response.status, 400, `${key}: ${response.text}`);
  }

  const viaQuery = await ana.send('PUT', '/api/me/schedule?userId=' + other.user.id, confirmedBody({
    slots: [{ period: 4, title: 'History' }]
  }));
  assert.equal(viaQuery.status, 200, viaQuery.text);
  assert.equal(ctx.app.store.get('personalSchedules', other.user.id), null);
  assert.equal(ctx.app.store.get('personalSchedules', student.user.id).slots[0].title, 'History');
});

test('a reviewed empty class list saves without inventing a class and survives later deferral', async (t) => {
  const ctx = await startApp(t);
  const student = await registerStudent(ctx);
  const owner = client(ctx, student);
  const unreviewed = await owner.send('PUT', '/api/me/schedule', confirmedBody({ slots: [], reviewed: false }));
  assert.equal(unreviewed.status, 400);
  const saved = await owner.send('PUT', '/api/me/schedule', confirmedBody({ slots: [] }));
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.json.item.status, 'saved');
  assert.deepEqual(saved.json.item.slots, []);
  assert.deepEqual((await owner.get('/api/me/schedule')).json.item, saved.json.item);
  assert.deepEqual((await owner.send('POST', '/api/me/schedule/skip', {})).json.item, saved.json.item);
  assert.deepEqual(ctx.app.store.list('classes'), []);
  assert.deepEqual(ctx.app.store.list('memberships'), []);
});

test('PUT validates slot count, period bounds, uniqueness, text sizes and slot keys', async (t) => {
  const ctx = await startApp(t);
  const student = await registerStudent(ctx);
  const ana = client(ctx, student);

  const tooMany = Array.from({ length: 9 }, (_, index) => ({
    period: index + 1, title: `Class ${index + 1}`
  }));
  const cases = [
    { slots: {} },
    { slots: null },
    { slots: [], reviewed: false },
    { slots: tooMany },
    { slots: [null] },
    { slots: ['period 1'] },
    { slots: [{ period: 0, title: 'Zero' }] },
    { slots: [{ period: 9, title: 'Nine' }] },
    { slots: [{ period: 1.5, title: 'Fraction' }] },
    { slots: [{ period: '2', title: 'String period' }] },
    { slots: [{ period: null, title: 'Null period' }] },
    { slots: [{ period: 1, title: 'First' }, { period: 1, title: 'Duplicate' }] },
    { slots: [{ period: 1, title: '   ' }] },
    { slots: [{ period: 1, title: 'x'.repeat(121) }] },
    { slots: [{ period: 1, title: 5 }] },
    { slots: [{ period: 1, title: 'Math', teacher: 't'.repeat(81) }] },
    { slots: [{ period: 1, title: 'Math', room: 'r'.repeat(41) }] },
    { slots: [{ period: 1, title: 'Math', teacher: 7 }] },
    { slots: [{ period: 1, title: 'Math', room: false }] },
    { slots: [{ period: 1, title: 'Math', name: 'Ana Lee' }] },
    { slots: [{ period: 1, title: 'Math', id: 'slot-1' }] },
    { slots: [{ period: 1, title: 'Math', email: 'ana@example.test' }] }
  ];

  for (const patch of cases) {
    const response = await ana.send('PUT', '/api/me/schedule', confirmedBody(patch));
    assert.equal(response.status, 400, `${JSON.stringify(patch)} -> ${response.text}`);
  }

  for (const [key, value] of [['lunch', 'third'], ['lunch', null], ['source', 'ocr'], ['source', null]]) {
    const response = await ana.send('PUT', '/api/me/schedule', confirmedBody({ [key]: value }));
    assert.equal(response.status, 400, `${key}=${value}: ${response.text}`);
  }

  const eight = await ana.send('PUT', '/api/me/schedule', confirmedBody({
    slots: Array.from({ length: 8 }, (_, index) => ({ period: index + 1, title: `Period ${index + 1}` }))
  }));
  assert.equal(eight.status, 200, eight.text);
  assert.equal(eight.json.item.slots.length, 8);
});

test('a rejected update leaves the previously confirmed schedule untouched', async (t) => {
  const ctx = await startApp(t);
  const student = await registerStudent(ctx);
  const ana = client(ctx, student);
  const saved = await ana.send('PUT', '/api/me/schedule', confirmedBody({
    slots: [{ period: 2, title: 'Chemistry', teacher: 'Dr. Rao', room: '204' }],
    lunch: 'first', source: 'screenshot'
  }));
  assert.equal(saved.status, 200, saved.text);
  const before = saved.json.item;

  for (const patch of [
    { slots: [{ period: 10, title: 'Bad' }] },
    { slots: [{ period: 1, title: 'Ok' }, { period: 1, title: 'Duplicate' }] },
    { reviewed: false },
    { userId: 'someone-else' }
  ]) {
    const response = await ana.send('PUT', '/api/me/schedule', confirmedBody(patch));
    assert.equal(response.status, 400, response.text);
  }

  const after = await ana.get('/api/me/schedule');
  assert.deepEqual(after.json.item, before);
  const record = ctx.app.store.get('personalSchedules', student.user.id);
  assert.deepEqual(record.slots, [{ period: 2, title: 'Chemistry', teacher: 'Dr. Rao', room: '204' }]);
});

// ------------------------------------------------------- skip, clear, persistence

test('skip marks a new list skipped but never erases an existing saved list', async (t) => {
  const ctx = await startApp(t);
  const student = await registerStudent(ctx);
  const ana = client(ctx, student);

  const skipped = await ana.send('POST', '/api/me/schedule/skip', {});
  assert.equal(skipped.status, 200, skipped.text);
  assert.equal(skipped.json.item.status, 'skipped');
  assert.deepEqual(skipped.json.item.slots, []);
  assert.equal(skipped.json.item.lunch, 'unknown');
  assert.equal(skipped.json.item.source, null);
  assert.equal(typeof skipped.json.item.updatedAt, 'string');
  assert.deepEqual((await ana.get('/api/me/schedule')).json.item, skipped.json.item);

  const saved = await ana.send('PUT', '/api/me/schedule', confirmedBody({
    slots: [{ period: 6, title: 'Robotics', room: 'Lab 2' }],
    lunch: 'second', source: 'manual'
  }));
  assert.equal(saved.status, 200, saved.text);

  const skipAfterSave = await ana.send('POST', '/api/me/schedule/skip', {});
  assert.equal(skipAfterSave.status, 200, skipAfterSave.text);
  assert.deepEqual(skipAfterSave.json.item, saved.json.item);
  assert.deepEqual(
    ctx.app.store.get('personalSchedules', student.user.id).slots,
    [{ period: 6, title: 'Robotics', room: 'Lab 2' }]
  );
});

test('DELETE clears confirmed fields and leaves the student in a skipped state', async (t) => {
  const ctx = await startApp(t);
  const student = await registerStudent(ctx);
  const ana = client(ctx, student);
  await ana.send('PUT', '/api/me/schedule', confirmedBody({
    slots: [{ period: 4, title: 'World History', teacher: 'Mr. Cole' }],
    lunch: 'first', source: 'screenshot'
  }));

  const cleared = await ana.send('DELETE', '/api/me/schedule');
  assert.equal(cleared.status, 200, cleared.text);
  assert.equal(cleared.json.item.status, 'skipped');
  assert.deepEqual(cleared.json.item.slots, []);
  assert.equal(cleared.json.item.lunch, 'unknown');
  assert.equal(cleared.json.item.source, null);
  assert.equal(typeof cleared.json.item.updatedAt, 'string');
  assert.deepEqual((await ana.get('/api/me/schedule')).json.item, cleared.json.item);
  assert.deepEqual(ctx.app.store.get('personalSchedules', student.user.id).slots, []);

  const clearAgain = await ana.send('DELETE', '/api/me/schedule');
  assert.equal(clearAgain.status, 200, clearAgain.text);
  assert.equal(clearAgain.json.item.status, 'skipped');
});

test('skip and delete are CSRF-protected and deny non-student roles', async (t) => {
  const ctx = await startApp(t);
  const student = await registerStudent(ctx);
  const teacher = makeUser(ctx, { username: 'teacher.one', role: 'teacher' });
  const teacherSession = await login(ctx, teacher.username);

  for (const [method, path] of [
    ['POST', '/api/me/schedule/skip'],
    ['DELETE', '/api/me/schedule']
  ]) {
    const anonymous = await rawRequest(ctx.base, path, { method });
    assert.equal(anonymous.status, 401, `${method} anonymous`);
    const noToken = await rawRequest(ctx.base, path, {
      method, headers: { cookie: student.cookie }
    });
    assert.equal(noToken.status, 403, `${method} CSRF`);
    const denied = await client(ctx, teacherSession).send(method, path, {});
    assert.equal(denied.status, 403, `${method} teacher`);
    assert.equal(denied.json.error.includes('student'), true);
  }
  assert.deepEqual((await client(ctx, student).get('/api/me/schedule')).json.item, NEW_ITEM);
});

test('saved and skipped schedules persist in SQLite across app reopen, isolated by student', async (t) => {
  const dbPath = tempDb();
  let ctx = await startApp(t, dbPath);
  const first = await registerStudent(ctx);
  const second = await registerStudent(ctx, { username: 'ben.ortiz', displayName: 'Ben Ortiz' });

  const saved = await client(ctx, first).send('PUT', '/api/me/schedule', confirmedBody({
    slots: [{ period: 2, title: 'Chemistry', teacher: 'Dr. Rao' }],
    lunch: 'first', source: 'screenshot'
  }));
  assert.equal(saved.status, 200, saved.text);
  const skipped = await client(ctx, second).send('POST', '/api/me/schedule/skip', {});
  assert.equal(skipped.status, 200, skipped.text);

  await new Promise((resolve) => ctx.app.server.close(resolve));
  ctx.app.store.close();

  const reopened = await startApp(t, dbPath);
  const firstLogin = await login(reopened, first.user.username);
  const secondLogin = await login(reopened, second.user.username);
  const firstItem = await client(reopened, firstLogin).get('/api/me/schedule');
  const secondItem = await client(reopened, secondLogin).get('/api/me/schedule');

  assert.deepEqual(firstItem.json.item, saved.json.item);
  assert.deepEqual(secondItem.json.item, skipped.json.item);
  assert.equal(reopened.app.store.list('personalSchedules').length, 2);
  assert.deepEqual(reopened.app.store.list('memberships'), []);
});

test('the composed community app registers the routes and leaves /api/schedule membership-based', async (t) => {
  const { createCommunityApp } = await import('./app.mjs');
  const app = createCommunityApp({
    dbPath: ':memory:', push: { publicKey: '', privateKey: '', subject: '' }
  });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => {
      if (!app.server.listening) return resolve();
      app.server.close(resolve);
    });
    try { app.store.close(); } catch { /* already closed */ }
  });

  const student = await registerStudent({ app, base });
  const ana = client({ base }, student);
  const personal = await ana.send('PUT', '/api/me/schedule', confirmedBody({
    slots: [{ period: 7, title: 'Private Chemistry' }]
  }));
  assert.equal(personal.status, 200, personal.text);

  const classSchedule = await ana.get('/api/schedule');
  assert.equal(classSchedule.status, 200, classSchedule.text);
  assert.equal(classSchedule.text.includes('Private Chemistry'), false);
  assert.equal(classSchedule.text.includes(student.user.id), false);
  assert.deepEqual(app.store.list('memberships'), []);
  assert.deepEqual(app.store.list('classes'), []);
});

test('confirmed writes reject every non-student role and anonymous callers', async (t) => {
  const ctx = await startApp(t);
  const anonymousPut = await rawRequest(ctx.base, '/api/me/schedule', {
    method: 'PUT', body: confirmedBody()
  });
  assert.equal(anonymousPut.status, 401);

  for (const role of ['teacher', 'parent', 'admin']) {
    const user = makeUser(ctx, { username: `${role}.writer`, role });
    const session = await login(ctx, user.username);
    for (const [method, path, body] of [
      ['PUT', '/api/me/schedule', confirmedBody()],
      ['POST', '/api/me/schedule/skip', {}],
      ['DELETE', '/api/me/schedule', undefined]
    ]) {
      const response = await client(ctx, session).send(method, path, body);
      assert.equal(response.status, 403, `${role} ${method}: ${response.text}`);
      assert.equal(response.json.error.includes('student'), true);
    }
  }
});
