// Real HTTP + real in-memory SQLite integration tests for the study domain.
// The app is assembled through createApp(register: [registerStudy]); fixtures
// (verified accounts, classes, memberships, peer connections) are written to
// the same store the HTTP routes read. No mocked permission layer.

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { createApp } from './core.mjs';
import { registerStudy } from './study.mjs';
import { now } from './utils.mjs';

const PASSWORD = 'correct horse 9';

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

async function startApp(t) {
  const app = createApp({ dbPath: ':memory:', register: [registerStudy] });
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

function client(ctx, session) {
  return {
    get: (path) => rawRequest(ctx.base, path, { headers: { cookie: session.cookie } }),
    send: (method, path, body) =>
      rawRequest(ctx.base, path, {
        method,
        body,
        headers: { cookie: session.cookie, 'x-csrf-token': session.csrf },
      }),
  };
}

async function registerUser(ctx, overrides = {}) {
  const body = {
    username: 'ana.lee',
    displayName: 'Ana Lee',
    password: PASSWORD,
    role: 'student',
    campus: 'rdhs',
    ageBand: '13-17',
    guardianConsent: true,
    ...overrides,
  };
  const response = await rawRequest(ctx.base, '/api/auth/register', { method: 'POST', body });
  assert.equal(response.status, 200, `registration for ${body.username}: ${response.text}`);
  return {
    user: response.json.user,
    cookie: cookieFrom(response),
    csrf: response.json.csrfToken,
    body,
  };
}

function setVerified(store, userId, extra = {}) {
  const user = store.get('users', userId);
  const updated = { ...user, verified: true, ...extra };
  store.put('users', updated);
  return updated;
}

function addClass(store, { id: classId, teacherId, campus = 'rdhs', title = 'Biology', subject = 'Science' }) {
  const classroom = {
    id: classId,
    teacherId,
    campus,
    title,
    subject,
    period: '2',
    term: '2026-27',
    code: `CODE-${classId}`,
    codeEnabled: true,
    archived: false,
    schedule: [],
    createdAt: now(),
  };
  store.put('classes', classroom);
  return classroom;
}

function addMember(store, classId, userId, status = 'approved') {
  const membership = { id: `${classId}:${userId}`, classId, userId, status };
  store.put('memberships', membership);
  return membership;
}

function addPeer(store, a, b, idSuffix = '') {
  const connection = {
    id: [a, b].sort().join(':'),
    fromId: a,
    toId: b,
    status: 'accepted',
    createdAt: now(),
  };
  store.put('connections', connection);
  return connection;
}

function removePeers(store, a, b) {
  for (const connection of store.list('connections')) {
    if (
      (connection.fromId === a && connection.toId === b) ||
      (connection.fromId === b && connection.toId === a)
    ) {
      store.delete('connections', connection.id);
    }
  }
}

function addBlock(store, fromId, toId) {
  store.put('blocks', { id: `${fromId}:${toId}`, fromId, toId, createdAt: now() });
}

function addFamilyLink(store, parentId, childId, status = 'approved') {
  const link = {
    id: `family:${parentId}:${childId}`,
    parentId,
    childId,
    status,
    createdAt: now(),
  };
  store.put('familyLinks', link);
  return link;
}

async function registerParent(ctx, overrides = {}) {
  const account = await registerUser(ctx, {
    username: 'pat.one',
    displayName: 'Pat One',
    role: 'parent',
    ageBand: '18+',
    guardianConsent: false,
    ...overrides,
  });
  setVerified(ctx.app.store, account.user.id);
  return account;
}

const CARDS = [
  { prompt: 'What is evaporation?', answer: 'Liquid water changing into water vapor' },
  { prompt: 'What is condensation?', answer: 'Water vapor changing into liquid water' },
  { prompt: 'What is precipitation?', answer: 'Water falling from clouds as rain or snow' },
  { prompt: 'What is a watershed?', answer: 'Land that drains water into one body of water' },
];

function cardsBody(cards = CARDS) {
  return cards.map((card) => ({ prompt: card.prompt, answer: card.answer }));
}

async function createSet(api, overrides = {}) {
  const response = await api.send('POST', '/api/sets', {
    title: 'Water cycle',
    subject: 'Science',
    sourceText: CARDS.map((card) => `${card.prompt}\t${card.answer}`).join('\n'),
    cards: cardsBody(),
    ...overrides,
  });
  assert.equal(response.status, 200, response.text);
  return response.json.item;
}

function correctAnswers(questions) {
  const answers = {};
  for (const question of questions) {
    const card = CARDS.find((item) => item.prompt === question.prompt);
    assert.ok(card, `fixture card for prompt ${question.prompt}`);
    answers[question.id] = card.answer;
  }
  return answers;
}

function assertNoAnswerLeak(questions) {
  for (const question of questions) {
    assert.deepEqual(Object.keys(question).sort(), ['id', 'options', 'prompt']);
    assert.equal('answer' in question, false);
    assert.equal('correctAnswer' in question, false);
    assert.equal('correct' in question, false);
  }
}

async function classroomFixture(t) {
  const ctx = await startApp(t);
  const teacher = await registerUser(ctx, { username: 'teach.one', displayName: 'Teacher One', role: 'teacher' });
  const otherTeacher = await registerUser(ctx, { username: 'teach.two', displayName: 'Teacher Two', role: 'teacher' });
  const studentA = await registerUser(ctx, { username: 'ana.lee', displayName: 'Ana Lee' });
  const studentB = await registerUser(ctx, { username: 'ben.park', displayName: 'Ben Park' });
  const outsider = await registerUser(ctx, { username: 'cy.jones', displayName: 'Cy Jones' });
  setVerified(ctx.app.store, teacher.user.id);
  setVerified(ctx.app.store, otherTeacher.user.id);
  setVerified(ctx.app.store, studentA.user.id);
  setVerified(ctx.app.store, studentB.user.id);
  setVerified(ctx.app.store, outsider.user.id);
  addClass(ctx.app.store, { id: 'class-bio', teacherId: teacher.user.id });
  for (const student of [studentA, studentB]) addMember(ctx.app.store, 'class-bio', student.user.id);
  addPeer(ctx.app.store, studentA.user.id, studentB.user.id);
  return { ctx, teacher, otherTeacher, studentA, studentB, outsider };
}

// ------------------------------------------------------------------- sets

test('personal set stays private, owner edits create a version, no one else can read it', async (t) => {
  const { ctx, studentA, studentB } = await classroomFixture(t);
  const a = client(ctx, studentA);
  const b = client(ctx, studentB);

  const set = await createSet(a);
  assert.equal(set.version, 1);
  assert.equal(set.published, false);
  assert.equal(set.access, 'owner');
  assert.equal(set.canEdit, true);
  assert.equal(set.cards.length, 4);
  assert.equal(set.owner.id, studentA.user.id);
  assert.equal(set.sourceText.length > 0, true, 'owner can read their private source');

  const ownList = await a.get('/api/sets');
  const listed = ownList.json.items.find((item) => item.id === set.id);
  assert.ok(listed);
  assert.equal('versions' in listed, false, 'version history is owner detail only, never list-level');
  assert.equal('shares' in listed, true);

  assert.equal((await b.get(`/api/sets/${set.id}`)).status, 403);
  const bList = await b.get('/api/sets');
  assert.equal(bList.status, 200);
  assert.equal(bList.json.items.length, 0);
  assert.equal((await b.send('PATCH', `/api/sets/${set.id}`, { title: 'Hijacked' })).status, 403);
  assert.equal((await b.send('DELETE', `/api/sets/${set.id}`)).status, 403);

  const edited = await a.send('PATCH', `/api/sets/${set.id}`, {
    cards: [...set.cards, { prompt: 'What is runoff?', answer: 'Water flowing over the ground into streams' }],
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.json.item.version, 2);
  assert.equal(edited.json.item.cards.length, 5);
  assert.equal(edited.json.item.versions.length, 1);
  assert.equal(edited.json.item.versions[0].version, 1);
  assert.equal(edited.json.item.versions[0].cards.length, 4);

  const unchanged = await a.send('PATCH', `/api/sets/${set.id}`, { title: 'Water cycle' });
  assert.equal(unchanged.status, 200);
  assert.equal(unchanged.json.item.version, 2, 'a no-op save does not invent a version');
});

test('teacher draft is reviewed then published to class; only the owner teacher can release it', async (t) => {
  const { ctx, teacher, otherTeacher, studentA, studentB, outsider } = await classroomFixture(t);
  const teacherApi = client(ctx, teacher);
  const otherTeacherApi = client(ctx, otherTeacher);
  const a = client(ctx, studentA);
  const b = client(ctx, studentB);
  const c = client(ctx, outsider);

  const draft = await createSet(teacherApi, {
    title: 'Water cycle draft',
    classId: 'class-bio',
  });
  assert.equal(draft.published, false);
  assert.equal(draft.classId, 'class-bio');
  assert.equal(draft.access, 'owner');

  const aList = await a.get('/api/sets');
  assert.equal(aList.json.items.length, 0, 'draft is not visible to the class');
  assert.equal((await a.get(`/api/sets/${draft.id}`)).status, 403);
  assert.equal((await otherTeacherApi.get(`/api/sets/${draft.id}`)).status, 403);

  assert.equal((await a.send('POST', `/api/sets/${draft.id}/publish`, { published: true })).status, 403);
  assert.equal((await otherTeacherApi.send('POST', `/api/sets/${draft.id}/publish`, { published: true })).status, 403);

  const published = await teacherApi.send('POST', `/api/sets/${draft.id}/publish`, { published: true });
  assert.equal(published.status, 200);
  assert.equal(published.json.item.published, true);

  const studentView = await a.get(`/api/sets/${draft.id}`);
  assert.equal(studentView.status, 200);
  assert.equal(studentView.json.item.access, 'class');
  assert.equal(studentView.json.item.canEdit, false);
  assert.equal(studentView.json.item.cards.length, 4);
  assert.equal('shares' in studentView.json.item, false, 'share roster is owner-only');
  assert.equal((await b.get('/api/sets')).json.items.some((item) => item.id === draft.id), true);
  assert.equal((await c.get(`/api/sets/${draft.id}`)).status, 403);

  const studentEdit = await a.send('PATCH', `/api/sets/${draft.id}`, { title: 'Changed by student' });
  assert.equal(studentEdit.status, 403);

  const revised = await teacherApi.send('PATCH', `/api/sets/${draft.id}`, {
    sourceText: 'Teacher-reviewed source text',
  });
  assert.equal(revised.status, 200);
  assert.equal(revised.json.item.version, 2);
  assert.equal(revised.json.item.published, false, 'editing released class material returns it to draft');
  assert.equal(revised.json.item.publishedAt, null);
  assert.equal((await a.get(`/api/sets/${draft.id}`)).status, 403, 'students lose access until reviewed republish');
  assert.equal((await a.get('/api/sets')).json.items.some((item) => item.id === draft.id), false);

  const republished = await teacherApi.send('POST', `/api/sets/${draft.id}/publish`, { published: true });
  assert.equal(republished.status, 200);
  assert.equal(republished.json.item.published, true);
  assert.equal((await a.get(`/api/sets/${draft.id}`)).status, 200);

  const unpublished = await teacherApi.send('POST', `/api/sets/${draft.id}/publish`, { published: false });
  assert.equal(unpublished.status, 200);
  assert.equal((await a.get(`/api/sets/${draft.id}`)).status, 403);
  assert.equal((await a.get('/api/sets')).json.items.some((item) => item.id === draft.id), false);
});

test('unverified or revoked teachers cannot read, edit or control class sets', async (t) => {
  const { ctx, teacher, otherTeacher, studentA } = await classroomFixture(t);
  const teacherApi = client(ctx, teacher);
  const otherTeacherApi = client(ctx, otherTeacher);
  const set = await createSet(teacherApi, { classId: 'class-bio', title: 'Controlled material' });
  await teacherApi.send('POST', `/api/sets/${set.id}/publish`, { published: true });

  // Verified owner teacher has control.
  assert.equal((await teacherApi.get(`/api/sets/${set.id}`)).json.item.canPublish, true);

  // An unverified teacher owner loses both read and every control action.
  ctx.app.store.put('users', { ...ctx.app.store.get('users', teacher.user.id), verified: false });
  assert.equal((await teacherApi.get(`/api/sets/${set.id}`)).status, 403);
  assert.equal((await teacherApi.get('/api/sets')).json.items.some((item) => item.id === set.id), false);
  assert.equal((await teacherApi.send('PATCH', `/api/sets/${set.id}`, { title: 'Nope' })).status, 403);
  assert.equal((await teacherApi.send('POST', `/api/sets/${set.id}/publish`, { published: false })).status, 403);
  assert.equal((await teacherApi.send('DELETE', `/api/sets/${set.id}`)).status, 403);
  assert.equal((await teacherApi.get(`/api/sets/${set.id}/shares`)).status, 403);

  // Re-verified, but the class has been reassigned: the old owner no longer has
  // class access and therefore cannot read/control the class-owned set.
  setVerified(ctx.app.store, teacher.user.id);
  const classroom = ctx.app.store.get('classes', 'class-bio');
  ctx.app.store.put('classes', { ...classroom, teacherId: otherTeacher.user.id });
  assert.equal((await teacherApi.get(`/api/sets/${set.id}`)).status, 403);
  assert.equal((await teacherApi.send('PATCH', `/api/sets/${set.id}`, { title: 'Nope' })).status, 403);
  assert.equal((await teacherApi.send('DELETE', `/api/sets/${set.id}`)).status, 403);

  // The new class teacher can read released material but does not own it, so
  // edit/delete remain with the verified owner teacher + class access.
  const currentView = await otherTeacherApi.get(`/api/sets/${set.id}`);
  assert.equal(currentView.status, 200);
  assert.equal(currentView.json.item.access, 'class');
  assert.equal(currentView.json.item.canEdit, false);
  assert.equal((await otherTeacherApi.send('PATCH', `/api/sets/${set.id}`, { title: 'Nope' })).status, 403);
  assert.equal((await otherTeacherApi.send('DELETE', `/api/sets/${set.id}`)).status, 403);

  // Students still read the released set through current class membership.
  assert.equal((await client(ctx, studentA).get(`/api/sets/${set.id}`)).status, 200);
});

test('personal work is available to every role before approval; class sets still need a verified teacher', async (t) => {
  const ctx = await startApp(t);
  const student = await registerUser(ctx);
  const teacher = await registerUser(ctx, { username: 'teach.one', displayName: 'Teacher', role: 'teacher' });
  const parent = await registerUser(ctx, {
    username: 'pat.one',
    displayName: 'Pat One',
    role: 'parent',
    ageBand: '18+',
    guardianConsent: false,
  });
  const studentApi = client(ctx, student);
  const teacherApi = client(ctx, teacher);
  const parentApi = client(ctx, parent);
  const payload = { title: 'Mine', cards: cardsBody() };

  // Community/class approval is not required to keep private personal work.
  for (const api of [studentApi, teacherApi, parentApi]) {
    const created = await api.send('POST', '/api/sets', payload);
    assert.equal(created.status, 200, created.text);
    assert.equal(created.json.item.access, 'owner');
    const edited = await api.send('PATCH', `/api/sets/${created.json.item.id}`, { title: 'Mine, edited' });
    assert.equal(edited.status, 200);
    const flashcards = await api.send('POST', `/api/sets/${created.json.item.id}/practice`, { mode: 'flashcards' });
    assert.equal(flashcards.status, 200);
  }

  const parentList = await parentApi.get('/api/sets');
  assert.equal(parentList.status, 200, 'a parent sees their own private sets without a childId');
  assert.equal(parentList.json.items.length, 1);

  assert.equal(
    (await studentApi.send('POST', '/api/sets', { ...payload, classId: 'class-bio' })).status,
    403,
    'students cannot create class material'
  );
  assert.equal(
    (await teacherApi.send('POST', '/api/sets', { ...payload, classId: 'class-bio' })).status,
    403,
    'an unverified teacher cannot create class material'
  );

  setVerified(ctx.app.store, teacher.user.id);
  assert.equal(
    (await teacherApi.send('POST', '/api/sets', { ...payload, classId: 'class-bio' })).status,
    404,
    'verified teacher still needs an existing class they own'
  );
  addClass(ctx.app.store, { id: 'class-bio', teacherId: teacher.user.id });
  assert.equal(
    (await teacherApi.send('POST', '/api/sets', { ...payload, classId: 'class-bio' })).status,
    200
  );

  // Unverified owners may work privately but cannot share into the community.
  const firstStudentSet = (await studentApi.get('/api/sets')).json.items[0];
  const noShare = await studentApi.send('POST', `/api/sets/${firstStudentSet.id}/shares`, {
    username: 'teach.one',
    permission: 'view',
  });
  assert.equal(noShare.status, 403, 'sharing requires a verified owner');
});

// ---------------------------------------------------------------- sharing

test('student shares need a current mutual peer and revoke immediately on unshare, disconnect or block', async (t) => {
  const { ctx, studentA, studentB, outsider } = await classroomFixture(t);
  const a = client(ctx, studentA);
  const b = client(ctx, studentB);
  const c = client(ctx, outsider);
  const set = await createSet(a);

  const unapproved = await a.send('POST', `/api/sets/${set.id}/shares`, {
    username: 'cy.jones',
    permission: 'view',
  });
  assert.equal(unapproved.status, 403, 'a student without approved membership cannot receive a share');

  const nonPeer = await registerUser(ctx, { username: 'di.ng', displayName: 'Di Ng' });
  setVerified(ctx.app.store, nonPeer.user.id);
  addMember(ctx.app.store, 'class-bio', nonPeer.user.id);
  const nonPeerShare = await a.send('POST', `/api/sets/${set.id}/shares`, {
    username: 'di.ng',
    permission: 'view',
  });
  assert.equal(nonPeerShare.status, 403, 'same class is not enough; current mutual peers are required');

  const self = await a.send('POST', `/api/sets/${set.id}/shares`, { username: 'ana.lee', permission: 'view' });
  assert.equal(self.status, 400);

  const view = await a.send('POST', `/api/sets/${set.id}/shares`, {
    username: 'ben.park',
    permission: 'view',
  });
  assert.equal(view.status, 200, view.text);
  assert.equal(view.json.item.permission, 'view');

  const sharedView = await b.get(`/api/sets/${set.id}`);
  assert.equal(sharedView.status, 200);
  assert.equal(sharedView.json.item.access, 'shared');
  assert.equal(sharedView.json.item.canEdit, false);
  assert.equal('sourceText' in sharedView.json.item, false, 'view-only recipients never receive source text');
  assert.deepEqual(
    Object.keys(sharedView.json.item.owner).sort(),
    ['displayName', 'id'],
    'view-only recipients do not receive full owner account metadata'
  );
  assert.equal('versions' in sharedView.json.item, false);
  assert.equal((await b.send('PATCH', `/api/sets/${set.id}`, { title: 'Nope' })).status, 403);
  assert.equal((await b.get(`/api/sets/${set.id}/shares`)).status, 403, 'share roster is owner-only');

  const edit = await a.send('POST', `/api/sets/${set.id}/shares`, {
    username: 'ben.park',
    permission: 'edit',
  });
  assert.equal(edit.status, 200);
  const bEdit = await b.send('PATCH', `/api/sets/${set.id}`, { subject: 'Earth science' });
  assert.equal(bEdit.status, 200, bEdit.text);
  assert.equal(bEdit.json.item.access, 'shared');
  assert.equal(bEdit.json.item.canEdit, true);
  assert.equal(bEdit.json.item.version, 2);
  assert.equal((await b.send('POST', `/api/sets/${set.id}/publish`, { published: true })).status, 403);
  assert.equal((await b.send('PATCH', `/api/sets/${set.id}`, { classId: 'class-bio' })).status, 400);

  const shares = await a.get(`/api/sets/${set.id}/shares`);
  assert.equal(shares.json.items.length, 1);
  assert.equal(shares.json.items[0].user.username, 'ben.park');

  // Explicit revoke.
  assert.equal((await a.send('DELETE', `/api/sets/${set.id}/shares/${studentB.user.id}`)).status, 200);
  assert.equal((await b.get(`/api/sets/${set.id}`)).status, 403);
  assert.equal((await c.get('/api/sets')).json.items.length, 0);

  // The relationship itself is revalidated on every read: removing the
  // accepted connection or blocking revokes an existing share immediately.
  await a.send('POST', `/api/sets/${set.id}/shares`, { username: 'ben.park', permission: 'view' });
  assert.equal((await b.get(`/api/sets/${set.id}`)).status, 200);
  removePeers(ctx.app.store, studentA.user.id, studentB.user.id);
  assert.equal((await b.get(`/api/sets/${set.id}`)).status, 403, 'removed connection revokes immediately');
  assert.equal((await b.get('/api/sets')).json.items.some((item) => item.id === set.id), false);

  addPeer(ctx.app.store, studentA.user.id, studentB.user.id);
  assert.equal((await b.get(`/api/sets/${set.id}`)).status, 200);
  addBlock(ctx.app.store, studentB.user.id, studentA.user.id);
  assert.equal((await b.get(`/api/sets/${set.id}`)).status, 403, 'a block revokes immediately');
  assert.equal((await b.get('/api/sets')).json.items.some((item) => item.id === set.id), false);
});

test('teachers and parents can share personal work, but only through verified known relationships', async (t) => {
  const { ctx, teacher, otherTeacher, studentA, studentB } = await classroomFixture(t);
  const teacherApi = client(ctx, teacher);
  const otherTeacherApi = client(ctx, otherTeacher);
  const a = client(ctx, studentA);
  const parentOne = await registerParent(ctx, { username: 'pat.one', displayName: 'Pat One' });
  const parentTwo = await registerParent(ctx, { username: 'pat.two', displayName: 'Pat Two' });
  const parentThree = await registerParent(ctx, { username: 'pat.three', displayName: 'Pat Three' });
  const parentApi = client(ctx, parentOne);
  addFamilyLink(ctx.app.store, parentOne.user.id, studentA.user.id);
  addFamilyLink(ctx.app.store, parentTwo.user.id, studentB.user.id);

  const studentSet = await createSet(a, { title: 'Student personal' });
  assert.equal(
    (await a.send('POST', `/api/sets/${studentSet.id}/shares`, { username: 'pat.one', permission: 'view' })).status,
    200,
    'linked parent <-> child'
  );
  assert.equal(
    (await a.send('POST', `/api/sets/${studentSet.id}/shares`, { username: 'pat.two', permission: 'view' })).status,
    403,
    'another parent is not linked to this child'
  );
  assert.equal(
    (await a.send('POST', `/api/sets/${studentSet.id}/shares`, { username: 'teach.one', permission: 'view' })).status,
    200,
    'current pupil <-> teacher'
  );
  assert.equal(
    (await a.send('POST', `/api/sets/${studentSet.id}/shares`, { username: 'teach.two', permission: 'view' })).status,
    403,
    'a teacher who does not teach the student is not a known relationship'
  );
  assert.equal(
    (await a.send('POST', `/api/sets/${studentSet.id}/shares`, { username: 'pat.three', permission: 'view' })).status,
    403,
    'no arbitrary student-to-adult sharing'
  );

  const teacherSet = await createSet(teacherApi, { title: 'Teacher personal' });
  assert.equal(
    (await teacherApi.send('POST', `/api/sets/${teacherSet.id}/shares`, { username: 'ana.lee', permission: 'view' })).status,
    200,
    'teacher <-> current approved pupil'
  );
  assert.equal(
    (await teacherApi.send('POST', `/api/sets/${teacherSet.id}/shares`, { username: 'pat.one', permission: 'view' })).status,
    200,
    'teacher <-> parent only through the linked child in that teacher\'s class'
  );
  assert.equal(
    (await teacherApi.send('POST', `/api/sets/${teacherSet.id}/shares`, { username: 'pat.three', permission: 'view' })).status,
    403,
    'same-campus parent without a linked child in the class is not enough'
  );
  assert.equal(
    (await teacherApi.send('POST', `/api/sets/${teacherSet.id}/shares`, { username: 'teach.two', permission: 'view' })).status,
    200,
    'verified adult peers on the same campus'
  );
  assert.equal(
    (await otherTeacherApi.send('POST', `/api/sets/${teacherSet.id}/shares`, { username: 'ana.lee', permission: 'view' })).status,
    403,
    'only the owner can share'
  );

  const parentSet = await createSet(parentApi, { title: 'Parent personal' });
  assert.equal(
    (await parentApi.send('POST', `/api/sets/${parentSet.id}/shares`, { username: 'ana.lee', permission: 'view' })).status,
    200,
    'linked parent -> child'
  );
  assert.equal(
    (await parentApi.send('POST', `/api/sets/${parentSet.id}/shares`, { username: 'ben.park', permission: 'view' })).status,
    403,
    'a child who is not linked is not a known relationship'
  );
  assert.equal(
    (await parentApi.send('POST', `/api/sets/${parentSet.id}/shares`, { username: 'teach.one', permission: 'view' })).status,
    200,
    'parent <-> teacher only through the linked child in the teacher\'s class'
  );
  assert.equal(
    (await parentApi.send('POST', `/api/sets/${parentSet.id}/shares`, { username: 'pat.two', permission: 'view' })).status,
    200,
    'verified same-campus adult peers'
  );
  assert.equal(
    (await parentApi.send('POST', `/api/sets/${parentSet.id}/shares`, { username: 'cy.jones', permission: 'view' })).status,
    403,
    'no arbitrary adult-to-child share'
  );
});

test('class sets are shared only after review and remain view-only for the class', async (t) => {
  const { ctx, teacher, studentA, studentB } = await classroomFixture(t);
  const teacherApi = client(ctx, teacher);
  const a = client(ctx, studentA);

  const set = await createSet(teacherApi, { classId: 'class-bio' });
  assert.equal(
    (await teacherApi.send('POST', `/api/sets/${set.id}/shares`, { username: 'ben.park', permission: 'view' })).status,
    409,
    'a draft class set is not released and cannot be shared'
  );

  await teacherApi.send('POST', `/api/sets/${set.id}/publish`, { published: true });
  const classShare = await teacherApi.send('POST', `/api/sets/${set.id}/shares`, {
    username: 'ben.park',
    permission: 'view',
  });
  assert.equal(classShare.status, 200, classShare.text);
  assert.equal(
    (await teacherApi.send('POST', `/api/sets/${set.id}/shares`, { username: 'ben.park', permission: 'edit' })).status,
    400,
    'class material stays view-only even when explicitly shared'
  );
  assert.equal(
    (await a.send('POST', `/api/sets/${set.id}/shares`, { username: 'ben.park', permission: 'view' })).status,
    403,
    'only the owner may share'
  );
  const bView = await client(ctx, studentB).get(`/api/sets/${set.id}`);
  assert.equal(bView.status, 200);
  assert.equal(bView.json.item.canEdit, false);
  assert.equal('sourceText' in bView.json.item, false);
});

// --------------------------------------------------------------- practice

test('quiz practice hides answers until submit, scores on the server and records one event', async (t) => {
  const { ctx, studentA, studentB, outsider } = await classroomFixture(t);
  const a = client(ctx, studentA);
  const b = client(ctx, studentB);
  const c = client(ctx, outsider);
  const set = await createSet(a);
  await a.send('POST', `/api/sets/${set.id}/shares`, { username: 'ben.park', permission: 'view' });

  const started = await b.send('POST', `/api/sets/${set.id}/practice`, { mode: 'quiz', count: 4 });
  assert.equal(started.status, 200, started.text);
  const attempt = started.json.item;
  assert.equal(attempt.total, 4);
  assert.equal(attempt.questions.length, 4);
  assertNoAnswerLeak(attempt.questions);
  assert.equal('results' in attempt, false);

  const answers = correctAnswers(attempt.questions);
  const wrongId = attempt.questions[0].id;
  answers[wrongId] = 'definitely not the answer';
  const submitted = await b.send('POST', `/api/practice/${attempt.attemptId}/submit`, { answers });
  assert.equal(submitted.status, 200, submitted.text);
  assert.deepEqual(submitted.json.item.score, { correct: 3, total: 4, percent: 75 });
  assert.equal(submitted.json.item.results.length, 4);
  assert.equal(submitted.json.item.results.find((result) => result.questionId === wrongId).correct, false);
  assert.match(submitted.json.item.disclaimer, /not a class grade/i);

  const events = ctx.app.store.list('practiceEvents');
  assert.equal(events.length, 1);
  assert.equal(events[0].userId, studentB.user.id);
  assert.equal(events[0].setId, set.id);
  assert.equal(events[0].classId, null);
  assert.equal(events[0].correct, 3);
  assert.equal(events[0].total, 4);
  assert.equal(events[0].source, 'practice');

  const replay = await b.send('POST', `/api/practice/${attempt.attemptId}/submit`, { answers });
  assert.equal(replay.status, 409);
  assert.equal(ctx.app.store.list('practiceEvents').length, 1, 'replayed submit cannot double count');
  assert.equal((await c.send('POST', `/api/practice/${attempt.attemptId}/submit`, { answers })).status, 403);

  const history = await b.get('/api/practice');
  assert.equal(history.status, 200);
  assert.equal(history.json.summary.attempts, 1);
  assert.equal(history.json.summary.accuracy, 75);

  const partial = await b.send('POST', `/api/sets/${set.id}/practice`, { mode: 'quiz', count: 2 });
  const missing = correctAnswers(partial.json.item.questions);
  delete missing[partial.json.item.questions[0].id];
  assert.equal(
    (await b.send('POST', `/api/practice/${partial.json.item.attemptId}/submit`, { answers: missing })).status,
    400
  );
  assert.equal(ctx.app.store.list('practiceEvents').length, 1, 'invalid completion records nothing');
});

test('flashcards use only stored cards and class practice events carry the class id', async (t) => {
  const { ctx, teacher, studentA, studentB } = await classroomFixture(t);
  const teacherApi = client(ctx, teacher);
  const a = client(ctx, studentA);
  const b = client(ctx, studentB);
  const set = await createSet(teacherApi, { classId: 'class-bio' });
  await teacherApi.send('POST', `/api/sets/${set.id}/publish`, { published: true });

  const flashcards = await a.send('POST', `/api/sets/${set.id}/practice`, { mode: 'flashcards' });
  assert.equal(flashcards.status, 200);
  assert.equal(flashcards.json.item.mode, 'flashcards');
  assert.deepEqual(
    flashcards.json.item.cards.map((card) => card.prompt),
    CARDS.map((card) => card.prompt)
  );
  assert.equal(ctx.app.store.list('practiceEvents').length, 0, 'viewing cards is not a scored completion');

  const quiz = await b.send('POST', `/api/sets/${set.id}/practice`, { mode: 'quiz', count: 2 });
  const answers = correctAnswers(quiz.json.item.questions);
  await b.send('POST', `/api/practice/${quiz.json.item.attemptId}/submit`, { answers });
  const event = ctx.app.store.list('practiceEvents')[0];
  assert.equal(event.classId, 'class-bio');
});

test('practice accepts explicit semicolon alternatives and preserves math signs', async (t) => {
  const { ctx, studentA } = await classroomFixture(t);
  const a = client(ctx, studentA);
  const altCards = [
    { prompt: 'Solve x + 2 = 6', answer: 'x = 4; 4' },
    { prompt: 'What is 7 - 9?', answer: '-2; negative two' },
    { prompt: 'What is 2 + 3?', answer: '5; 2 + 3' },
  ];
  const set = await createSet(a, { title: 'Alternatives', cards: cardsBody(altCards) });

  const first = await a.send('POST', `/api/sets/${set.id}/practice`, { mode: 'quiz', count: 3 });
  assert.equal(first.status, 200, first.text);
  const byPrompt = new Map(first.json.item.questions.map((question) => [question.prompt, question.id]));
  for (const question of first.json.item.questions) {
    assert.equal(question.options.some((option) => option.includes(';')), false, 'options are single choices');
  }
  const solve = first.json.item.questions.find((question) => question.prompt === 'Solve x + 2 = 6');
  assert.equal(solve.options.includes('x = 4'), true, 'the correct option is the first explicit alternative');
  const accepted = {
    [byPrompt.get('Solve x + 2 = 6')]: 'x = 4',
    [byPrompt.get('What is 7 - 9?')]: '-2',
    [byPrompt.get('What is 2 + 3?')]: '2 + 3',
  };
  const acceptedSubmit = await a.send('POST', `/api/practice/${first.json.item.attemptId}/submit`, { answers: accepted });
  assert.equal(acceptedSubmit.status, 200, acceptedSubmit.text);
  assert.deepEqual(acceptedSubmit.json.item.score, { correct: 3, total: 3, percent: 100 });

  const alternate = await a.send('POST', `/api/sets/${set.id}/practice`, { mode: 'quiz', count: 3 });
  const alternatePrompt = new Map(alternate.json.item.questions.map((question) => [question.prompt, question.id]));
  const alternateSubmit = await a.send('POST', `/api/practice/${alternate.json.item.attemptId}/submit`, {
    answers: {
      [alternatePrompt.get('Solve x + 2 = 6')]: '4',
      [alternatePrompt.get('What is 7 - 9?')]: 'negative two',
      [alternatePrompt.get('What is 2 + 3?')]: '5',
    },
  });
  assert.equal(alternateSubmit.status, 200, alternateSubmit.text);
  assert.deepEqual(alternateSubmit.json.item.score, { correct: 3, total: 3, percent: 100 });

  const second = await a.send('POST', `/api/sets/${set.id}/practice`, { mode: 'quiz', count: 3 });
  const secondPrompt = new Map(second.json.item.questions.map((question) => [question.prompt, question.id]));
  const rejected = {
    [secondPrompt.get('Solve x + 2 = 6')]: 'x = -4',
    [secondPrompt.get('What is 7 - 9?')]: '- 2',
    [secondPrompt.get('What is 2 + 3?')]: '2 3',
  };
  const rejectedSubmit = await a.send('POST', `/api/practice/${second.json.item.attemptId}/submit`, { answers: rejected });
  assert.equal(rejectedSubmit.status, 200, rejectedSubmit.text);
  assert.deepEqual(rejectedSubmit.json.item.score, { correct: 0, total: 3, percent: 0 });
});

// -------------------------------------------------------------- challenges

test('peer challenge requires a mutual peer and real set access', async (t) => {
  const { ctx, studentA, studentB, outsider } = await classroomFixture(t);
  const a = client(ctx, studentA);
  const b = client(ctx, studentB);
  const c = client(ctx, outsider);
  const set = await createSet(a);

  const noAccess = await a.send('POST', '/api/challenges', {
    setId: set.id,
    peerId: studentB.user.id,
    questionCount: 4,
  });
  assert.equal(noAccess.status, 403);
  assert.match(noAccess.json.error, /Share the study set/i);

  const nonPeer = await a.send('POST', '/api/challenges', {
    setId: set.id,
    peerId: outsider.user.id,
    questionCount: 4,
  });
  assert.equal(nonPeer.status, 403);

  await a.send('POST', `/api/sets/${set.id}/shares`, { username: 'ben.park', permission: 'view' });
  const created = await a.send('POST', '/api/challenges', {
    setId: set.id,
    peerId: studentB.user.id,
    questionCount: 4,
  });
  assert.equal(created.status, 200, created.text);
  const challenge = created.json.item;
  assert.equal(challenge.status, 'pending');
  assert.equal(challenge.live, false);
  assert.equal(challenge.mode, 'async');
  assert.match(challenge.notice, /Not a live match/i);
  assertNoAnswerLeak(challenge.questions);
  assert.equal((await c.get(`/api/challenges/${challenge.id}`)).status, 403);
  assert.equal((await b.get(`/api/challenges/${challenge.id}`)).status, 200);
  const inviteePreview = await b.get(`/api/challenges/${challenge.id}`);
  assertNoAnswerLeak(inviteePreview.json.item.questions);

  const tooEarly = correctAnswers(inviteePreview.json.item.questions);
  assert.equal((await b.send('POST', `/api/challenges/${challenge.id}/answers`, { answers: tooEarly })).status, 409);
  assert.equal((await a.send('POST', `/api/challenges/${challenge.id}/answers`, { answers: tooEarly })).status, 409);
});

test('async challenge accept, submit, completion and no opponent answer leaks', async (t) => {
  const { ctx, studentA, studentB, outsider } = await classroomFixture(t);
  const a = client(ctx, studentA);
  const b = client(ctx, studentB);
  const c = client(ctx, outsider);
  const set = await createSet(a);
  await a.send('POST', `/api/sets/${set.id}/shares`, { username: 'ben.park', permission: 'view' });

  const created = await a.send('POST', '/api/challenges', {
    setId: set.id,
    username: 'ben.park',
    questionCount: 4,
  });
  const challenge = created.json.item;

  const accepted = await b.send('POST', `/api/challenges/${challenge.id}/accept`, {});
  assert.equal(accepted.status, 200, accepted.text);
  assert.equal(accepted.json.item.status, 'active');

  const aAnswers = correctAnswers(challenge.questions);
  const aDone = await a.send('POST', `/api/challenges/${challenge.id}/answers`, { answers: aAnswers });
  assert.equal(aDone.status, 200, aDone.text);
  assert.equal(aDone.json.item.yourResponse.correct, 4);
  assert.equal(aDone.json.item.opponentScore, null, 'opponent score waits for their submission');
  assert.equal(aDone.json.item.result, null);
  assert.equal(aDone.json.item.opponentSubmitted, false);
  assertNoAnswerLeak(aDone.json.item.questions);

  const bWaiting = await b.get(`/api/challenges/${challenge.id}`);
  assert.equal(bWaiting.status, 200);
  assert.equal(bWaiting.json.item.yourResponse, null, 'invitee sees no questions answers before own submit');
  assert.equal(bWaiting.json.item.opponentScore, null, 'opponent score is hidden until completion');
  assert.equal(bWaiting.json.item.opponentSubmitted, true);
  assertNoAnswerLeak(bWaiting.json.item.questions);

  const bAnswers = correctAnswers(challenge.questions);
  const half = Object.keys(bAnswers).slice(0, 2);
  for (const questionId of half) bAnswers[questionId] = 'not correct';
  const bDone = await b.send('POST', `/api/challenges/${challenge.id}/answers`, { answers: bAnswers });
  assert.equal(bDone.status, 200, bDone.text);
  assert.equal(bDone.json.item.status, 'completed');
  assert.equal(bDone.json.item.yourResponse.correct, 2);
  assert.equal(bDone.json.item.opponentScore.correct, 4);
  assert.equal(bDone.json.item.result.winnerId, studentA.user.id);
  assert.equal(bDone.json.item.result.tied, false);
  assert.equal(JSON.stringify(bDone.json.item).includes(aAnswers[Object.keys(aAnswers)[0]]), true);

  const events = ctx.app.store.list('practiceEvents');
  assert.equal(events.length, 2);
  assert.deepEqual(events.map((event) => event.source), ['challenge', 'challenge']);
  assert.equal(new Set(events.map((event) => event.id)).size, 2);

  const replay = await b.send('POST', `/api/challenges/${challenge.id}/answers`, { answers: bAnswers });
  assert.equal(replay.status, 409);
  assert.equal(ctx.app.store.list('practiceEvents').length, 2, 'replay cannot double count');

  assert.equal((await c.get(`/api/challenges/${challenge.id}`)).status, 403);
  assert.equal((await a.get('/api/challenges?box=outgoing')).json.items.length, 1);
  assert.equal((await b.get('/api/challenges?box=incoming')).json.items.length, 1);
});

test('challenge questions are an immutable snapshot when the set is edited later', async (t) => {
  const { ctx, studentA, studentB } = await classroomFixture(t);
  const a = client(ctx, studentA);
  const b = client(ctx, studentB);
  const set = await createSet(a);
  await a.send('POST', `/api/sets/${set.id}/shares`, { username: 'ben.park', permission: 'view' });
  const created = await a.send('POST', '/api/challenges', {
    setId: set.id,
    peerId: studentB.user.id,
    questionCount: 2,
  });
  const before = created.json.item.questions.map((question) => question.prompt).sort();

  const edit = await a.send('PATCH', `/api/sets/${set.id}`, {
    cards: [{ prompt: 'Brand new prompt', answer: 'Brand new answer' }],
  });
  assert.equal(edit.status, 200);
  assert.equal(edit.json.item.version, 2);

  const after = await b.get(`/api/challenges/${created.json.item.id}`);
  assert.equal(after.status, 200);
  assert.deepEqual(after.json.item.questions.map((question) => question.prompt).sort(), before);
  assert.equal(after.json.item.questions.some((question) => question.prompt === 'Brand new prompt'), false);
  assert.equal(after.json.item.set.version, 1, 'challenge records the set version it snapshotted');
});

test('declining, cancelling, self-challenge and lose-peer reads are enforced', async (t) => {
  const { ctx, studentA, studentB, outsider } = await classroomFixture(t);
  const a = client(ctx, studentA);
  const b = client(ctx, studentB);
  const c = client(ctx, outsider);
  const set = await createSet(a);
  await a.send('POST', `/api/sets/${set.id}/shares`, { username: 'ben.park', permission: 'view' });

  assert.equal(
    (await a.send('POST', '/api/challenges', { setId: set.id, peerId: studentA.user.id })).status,
    400
  );
  assert.equal(
    (await c.send('POST', '/api/challenges', { setId: set.id, peerId: studentB.user.id })).status,
    403,
    'outsider has no set access and no peer connection'
  );

  const first = await a.send('POST', '/api/challenges', {
    setId: set.id,
    peerId: studentB.user.id,
  });
  assert.equal(
    (await a.send('POST', '/api/challenges', { setId: set.id, peerId: studentB.user.id })).status,
    409,
    'one open challenge per pair and set'
  );
  const declined = await b.send('POST', `/api/challenges/${first.json.item.id}/decline`, {});
  assert.equal(declined.status, 200);
  assert.equal(declined.json.item.status, 'declined');

  const second = await a.send('POST', '/api/challenges', {
    setId: set.id,
    peerId: studentB.user.id,
  });
  const cancelled = await a.send('POST', `/api/challenges/${second.json.item.id}/cancel`, {});
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.json.item.status, 'cancelled');

  const third = await a.send('POST', '/api/challenges', {
    setId: set.id,
    peerId: studentB.user.id,
  });
  await b.send('POST', `/api/challenges/${third.json.item.id}/accept`, {});
  ctx.app.store.put('blocks', { id: [studentA.user.id, studentB.user.id].sort().join(':'), fromId: studentB.user.id, toId: studentA.user.id });
  assert.equal((await a.get(`/api/challenges/${third.json.item.id}`)).status, 403);
  assert.equal((await b.get(`/api/challenges/${third.json.item.id}`)).status, 403);
  assert.equal(
    (await a.send('POST', `/api/challenges/${third.json.item.id}/answers`, {
      answers: correctAnswers(third.json.item.questions),
    })).status,
    403
  );
  // Cancellation stays available to the creator after the peer/set access was
  // revoked by a block, including for an accepted (active) challenge.
  const activeCancel = await a.send('POST', `/api/challenges/${third.json.item.id}/cancel`, {});
  assert.equal(activeCancel.status, 200, activeCancel.text);
  assert.equal(activeCancel.json.item.status, 'cancelled');
  assert.equal(activeCancel.json.item.cancelReason, 'creator');
});

test('challenges expire, stay cancellable after access loss, and never lock owner deletion', async (t) => {
  const { ctx, studentA, studentB } = await classroomFixture(t);
  const a = client(ctx, studentA);
  const b = client(ctx, studentB);
  const set = await createSet(a);
  await a.send('POST', `/api/sets/${set.id}/shares`, { username: 'ben.park', permission: 'view' });

  const created = await a.send('POST', '/api/challenges', {
    setId: set.id,
    peerId: studentB.user.id,
  });
  assert.equal(created.status, 200, created.text);
  assert.ok(created.json.item.expiresAt);

  // Age the stored challenge without relying on fake timers.
  const challenge = ctx.app.store.get('challenges', created.json.item.id);
  ctx.app.store.put('challenges', {
    ...challenge,
    createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
    expiresAt: undefined,
  });
  const expiredView = await a.get(`/api/challenges/${created.json.item.id}`);
  assert.equal(expiredView.status, 200);
  assert.equal(expiredView.json.item.status, 'expired');
  assert.ok(expiredView.json.item.expiredAt);
  assert.equal(
    (await b.send('POST', `/api/challenges/${created.json.item.id}/accept`, {})).status,
    409,
    'an expired challenge cannot be accepted'
  );
  assert.equal(
    (await a.get('/api/challenges?status=expired')).json.items.some((item) => item.id === created.json.item.id),
    true
  );

  // A fresh pending challenge can be cancelled by its creator even after the
  // owner revokes the set share, so cleanup never depends on the old grant.
  const pending = await a.send('POST', '/api/challenges', {
    setId: set.id,
    peerId: studentB.user.id,
  });
  assert.equal(pending.status, 200, pending.text);
  await a.send('DELETE', `/api/sets/${set.id}/shares/${studentB.user.id}`);
  assert.equal((await b.get(`/api/challenges/${pending.json.item.id}`)).status, 403);
  const pendingCancel = await a.send('POST', `/api/challenges/${pending.json.item.id}/cancel`, {});
  assert.equal(pendingCancel.status, 200, pendingCancel.text);
  assert.equal(pendingCancel.json.item.status, 'cancelled');

  // Owner deletion cancels an open challenge instead of returning a permanent
  // 409 delete-lock. The immutable challenge record survives as history.
  await a.send('POST', `/api/sets/${set.id}/shares`, { username: 'ben.park', permission: 'view' });
  const active = await a.send('POST', '/api/challenges', {
    setId: set.id,
    peerId: studentB.user.id,
  });
  await b.send('POST', `/api/challenges/${active.json.item.id}/accept`, {});
  const removed = await a.send('DELETE', `/api/sets/${set.id}`);
  assert.equal(removed.status, 200, removed.text);
  assert.equal((await a.get(`/api/sets/${set.id}`)).status, 404);
  const stored = ctx.app.store.get('challenges', active.json.item.id);
  assert.equal(stored.status, 'cancelled');
  assert.equal(stored.cancelReason, 'set_deleted');
  assert.equal(stored.cancelledBy, studentA.user.id);
});

// ---------------------------------------------------------------- reports

test('student issue reports only apply to released material and class teachers moderate them', async (t) => {
  const { ctx, teacher, otherTeacher, studentA, studentB, outsider } = await classroomFixture(t);
  const teacherApi = client(ctx, teacher);
  const otherTeacherApi = client(ctx, otherTeacher);
  const a = client(ctx, studentA);
  const b = client(ctx, studentB);
  const c = client(ctx, outsider);

  const personal = await createSet(a);
  assert.equal(
    (await a.send('POST', `/api/sets/${personal.id}/reports`, { reason: 'typo' })).status,
    400,
    'owners edit rather than report'
  );
  assert.equal(
    (await c.send('POST', `/api/sets/${personal.id}/reports`, { reason: 'typo' })).status,
    403
  );
  await a.send('POST', `/api/sets/${personal.id}/shares`, { username: 'ben.park', permission: 'view' });
  const sharedReport = await b.send('POST', `/api/sets/${personal.id}/reports`, {
    reason: 'wrong_answer',
    cardId: personal.cards[0].id,
    note: 'The answer box says the opposite.',
  });
  assert.equal(sharedReport.status, 200, sharedReport.text);
  assert.match(sharedReport.json.item.disclaimer, /not an official grade/i);
  assert.equal(sharedReport.json.item.status, 'open');
  assert.equal(sharedReport.json.item.cardPrompt, personal.cards[0].prompt);
  const duplicate = await b.send('POST', `/api/sets/${personal.id}/reports`, {
    reason: 'wrong_answer',
    cardId: personal.cards[0].id,
  });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.json.duplicate, true);
  assert.equal(ctx.app.store.list('setReports').length, 1);
  assert.equal((await b.get(`/api/sets/${personal.id}/reports`)).status, 403);
  assert.equal((await a.get(`/api/sets/${personal.id}/reports`)).status, 403);

  const classSet = await createSet(teacherApi, { classId: 'class-bio', title: 'Class water cycle' });
  assert.equal(
    (await b.send('POST', `/api/sets/${classSet.id}/reports`, { reason: 'unclear' })).status,
    403,
    'draft class material is not released'
  );
  await teacherApi.send('POST', `/api/sets/${classSet.id}/publish`, { published: true });
  const classReport = await b.send('POST', `/api/sets/${classSet.id}/reports`, {
    reason: 'unclear',
    cardId: classSet.cards[1].id,
  });
  assert.equal(classReport.status, 200);
  const storedReport = ctx.app.store.list('setReports').find((report) => report.id === classReport.json.item.id);
  assert.equal(storedReport.evidence.setTitle, 'Class water cycle');
  assert.equal(storedReport.evidence.version, 1);
  assert.equal(storedReport.evidence.cardPrompt, classSet.cards[1].prompt);
  assert.equal(storedReport.evidence.cardAnswer, classSet.cards[1].answer);

  const teacherSetView = await teacherApi.get(`/api/sets/${classSet.id}`);
  assert.equal(teacherSetView.json.item.canModerate, true);
  assert.equal(teacherSetView.json.item.openReportCount, 1);

  // The teacher edits and re-releases the card later; the report still shows
  // exactly what the student saw, not the live (rewritten) set.
  const revisedClass = await teacherApi.send('PATCH', `/api/sets/${classSet.id}`, {
    title: 'Rewritten class water cycle',
    cards: [{ prompt: 'Rewritten prompt', answer: 'Rewritten answer' }],
  });
  assert.equal(revisedClass.status, 200);
  assert.equal(revisedClass.json.item.published, false);
  assert.equal((await teacherApi.get(`/api/sets/${classSet.id}`)).json.item.openReportCount, 1);

  const queue = await teacherApi.get(`/api/sets/${classSet.id}/reports?status=open`);
  assert.equal(queue.status, 200);
  assert.equal(queue.json.items.length, 1);
  assert.match(queue.json.items[0].disclaimer, /teacher or administrator must review/i);
  assert.equal(queue.json.items[0].setTitle, 'Class water cycle');
  assert.equal(queue.json.items[0].cardPrompt, classSet.cards[1].prompt);
  assert.equal(queue.json.items[0].cardAnswer, classSet.cards[1].answer);
  assert.equal(queue.json.items[0].setVersion, 1);
  assert.equal('reporter' in queue.json.items[0], false, 'teacher report DTOs omit reporter identity');
  assert.equal(queue.json.items[0].evidence.cardPrompt, classSet.cards[1].prompt);
  assert.equal((await otherTeacherApi.get(`/api/sets/${classSet.id}/reports`)).status, 403);

  assert.equal(
    (await teacherApi.send('DELETE', `/api/sets/${classSet.id}`)).status,
    409,
    'an unresolved report blocks owner deletion'
  );
  assert.equal(
    (await a.send('DELETE', `/api/sets/${personal.id}`)).status,
    409,
    'unresolved reports block deletion of personal sets too'
  );

  const resolved = await teacherApi.send('PATCH', `/api/sets/${classSet.id}/reports/${classReport.json.item.id}`, {
    status: 'resolved',
  });
  assert.equal(resolved.status, 200);
  assert.equal(resolved.json.item.status, 'resolved');
  assert.equal('reporter' in resolved.json.item, false);
  assert.equal((await teacherApi.get(`/api/sets/${classSet.id}/reports?status=open`)).json.items.length, 0);
  assert.equal((await a.send('PATCH', `/api/sets/${classSet.id}/reports/${classReport.json.item.id}`, {
    status: 'dismissed',
  })).status, 403);
  assert.equal((await teacherApi.send('DELETE', `/api/sets/${classSet.id}`)).status, 200);
});

// ----------------------------------------------------------------- family

test('a parent sees only live child class/share access and never private child set metadata', async (t) => {
  const { ctx, teacher, studentA, studentB } = await classroomFixture(t);
  const teacherApi = client(ctx, teacher);
  const a = client(ctx, studentA);
  const b = client(ctx, studentB);
  const parent = await registerParent(ctx, { username: 'pat.one', displayName: 'Pat One' });
  addFamilyLink(ctx.app.store, parent.user.id, studentA.user.id);
  const parentApi = client(ctx, parent);
  const classSet = await createSet(teacherApi, { classId: 'class-bio', title: 'Class set' });
  await teacherApi.send('POST', `/api/sets/${classSet.id}/publish`, { published: true });
  const privateSet = await createSet(a, { title: 'My private notes' });
  const peerSet = await createSet(b, { title: 'Shared with Ana' });
  await b.send('POST', `/api/sets/${peerSet.id}/shares`, { username: 'ana.lee', permission: 'view' });

  const list = await parentApi.get(`/api/sets?childId=${studentA.user.id}`);
  assert.equal(list.status, 200, list.text);
  const titles = list.json.items.map((item) => item.title).sort();
  assert.deepEqual(titles, ['Class set', 'Shared with Ana']);
  assert.equal(list.json.items.every((item) => item.access === 'parent'), true);
  assert.equal(list.json.items.some((item) => item.id === privateSet.id), false);
  for (const item of list.json.items) {
    assert.equal('sourceText' in item, false, 'family view is view-only');
    assert.deepEqual(Object.keys(item.owner).sort(), ['displayName', 'id']);
    assert.equal('versions' in item, false);
  }

  assert.equal((await parentApi.get(`/api/sets/${classSet.id}?childId=${studentA.user.id}`)).status, 200);
  assert.equal((await parentApi.get(`/api/sets/${privateSet.id}?childId=${studentA.user.id}`)).status, 403);
  assert.equal((await parentApi.get(`/api/sets/${peerSet.id}?childId=${studentB.user.id}`)).status, 403);
  assert.equal((await parentApi.get('/api/sets')).status, 200, 'own personal list is separate from family view');
  assert.equal((await parentApi.get('/api/sets')).json.items.length, 0);

  // Child practice on a class set, a shared set and their own private set.
  for (const source of [classSet, peerSet, privateSet]) {
    const quiz = await a.send('POST', `/api/sets/${source.id}/practice`, { mode: 'quiz', count: 2 });
    assert.equal(quiz.status, 200, quiz.text);
    await a.send('POST', `/api/practice/${quiz.json.item.attemptId}/submit`, {
      answers: correctAnswers(quiz.json.item.questions),
    });
  }
  const childHistory = await parentApi.get(`/api/practice?childId=${studentA.user.id}`);
  assert.equal(childHistory.status, 200);
  assert.equal(childHistory.json.summary.attempts, 2, 'private child practice is excluded');
  assert.equal(childHistory.json.items.some((event) => event.setId === privateSet.id), false);
  assert.equal((await parentApi.get(`/api/practice?childId=${studentB.user.id}`)).status, 403);

  // Revoking the share removes both metadata and its practice history at once.
  assert.equal((await b.send('DELETE', `/api/sets/${peerSet.id}/shares/${studentA.user.id}`)).status, 200);
  const afterUnshare = await parentApi.get(`/api/sets?childId=${studentA.user.id}`);
  assert.deepEqual(afterUnshare.json.items.map((item) => item.title), ['Class set']);
  assert.equal((await parentApi.get(`/api/sets/${peerSet.id}?childId=${studentA.user.id}`)).status, 403);
  const afterUnshareHistory = await parentApi.get(`/api/practice?childId=${studentA.user.id}`);
  assert.equal(afterUnshareHistory.json.summary.attempts, 1);
  assert.equal(afterUnshareHistory.json.items.some((event) => event.setId === peerSet.id), false);

  // Losing the class membership removes the class set and its history too.
  const membership = ctx.app.store.get('memberships', `class-bio:${studentA.user.id}`);
  ctx.app.store.put('memberships', { ...membership, status: 'revoked' });
  assert.equal((await parentApi.get(`/api/sets?childId=${studentA.user.id}`)).json.items.length, 0);
  assert.equal((await parentApi.get(`/api/sets/${classSet.id}?childId=${studentA.user.id}`)).status, 403);
  assert.equal((await parentApi.get(`/api/practice?childId=${studentA.user.id}`)).json.summary.attempts, 0);

  // A revoked family link closes the family view entirely.
  addMember(ctx.app.store, 'class-bio', studentA.user.id);
  assert.equal((await parentApi.get(`/api/sets?childId=${studentA.user.id}`)).json.items.length, 1);
  const link = ctx.app.store.get('familyLinks', `family:${parent.user.id}:${studentA.user.id}`);
  ctx.app.store.put('familyLinks', { ...link, status: 'revoked' });
  assert.equal((await parentApi.get(`/api/sets?childId=${studentA.user.id}`)).status, 403);
  assert.equal((await parentApi.get(`/api/practice?childId=${studentA.user.id}`)).status, 403);
});

// --------------------------------------------------------- HTTP hardening

test('study routes require a session, CSRF and an allowed host', async (t) => {
  const { ctx, studentA } = await classroomFixture(t);
  const a = client(ctx, studentA);
  const set = await createSet(a);

  const noSession = await rawRequest(ctx.base, '/api/sets');
  assert.equal(noSession.status, 401);

  const noCsrf = await rawRequest(ctx.base, '/api/sets', {
    method: 'POST',
    body: { title: 'No token', cards: cardsBody() },
    headers: { cookie: studentA.cookie },
  });
  assert.equal(noCsrf.status, 403);
  assert.match(noCsrf.json.error, /CSRF/i);

  const badOrigin = await rawRequest(ctx.base, `/api/sets/${set.id}`, {
    method: 'PATCH',
    body: { title: 'Bad origin' },
    headers: { cookie: studentA.cookie, 'x-csrf-token': studentA.csrf, origin: 'https://evil.example' },
  });
  assert.equal(badOrigin.status, 403);

  const badHost = await rawRequest(ctx.base, '/api/sets', { headers: { host: 'evil.example' } });
  assert.equal(badHost.status, 403);
});
