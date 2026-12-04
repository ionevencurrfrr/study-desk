// Classroom + schedule tests. Real HTTP against createApp, real SQLite, no mocks.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';

import { createApp } from './core.mjs';
import { registerClassrooms, computeNowNext, validateSchedule, validateExceptions } from './classrooms.mjs';

const tempDirs = [];
function tempDb() {
  const dir = mkdtempSync(joinPath(tmpdir(), 'study-desk-classes-'));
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

async function startApp(t, dbPath = tempDb()) {
  const app = createApp({ dbPath, register: [registerClassrooms] });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const ctx = {
    app,
    base,
    async request(path, opts = {}) { return rawRequest(base, path, opts); }
  };
  t.after(async () => {
    await new Promise((resolve) => {
      if (!app.server.listening) return resolve();
      app.server.close(resolve);
    });
    try { app.store.close(); } catch { /* already closed */ }
  });
  return ctx;
}

const PASSWORD = 'correct horse 9';
async function signUp(ctx, { role = 'student', username, displayName, campus = 'rdhs', ageBand = role === 'student' ? '13-17' : '18+' } = {}) {
  const body = {
    username, displayName: displayName || username, password: PASSWORD, role, campus, ageBand,
    guardianConsent: ageBand === '13-17'
  };
  const response = await rawRequest(ctx.base, '/api/auth/register', { method: 'POST', body });
  assert.equal(response.status, 200, response.text);
  const session = {
    cookie: cookieFrom(response),
    csrf: response.json.csrfToken,
    id: response.json.user.id,
    user: response.json.user,
    async request(path, opts = {}) {
      return rawRequest(ctx.base, path, {
        ...opts,
        headers: { cookie: this.cookie, 'x-csrf-token': this.csrf, ...(opts.headers || {}) }
      });
    }
  };
  return session;
}

function verifyTeacher(ctx, session) {
  const record = ctx.app.store.get('users', session.id);
  assert.ok(record);
  ctx.app.store.put('users', { ...record, verified: true, approvalStatus: 'approved', verifiedAt: new Date().toISOString() });
}

const BASE_CLASS = { title: 'Algebra I', subject: 'Math', period: 'Period 2', term: '2026-2027', schedule: [{ days: [1, 3], start: '09:00', end: '10:00' }] };

async function makeClass(teacher, overrides = {}) {
  const response = await teacher.request('/api/classes', { method: 'POST', body: { ...BASE_CLASS, ...overrides } });
  assert.equal(response.status, 200, response.text);
  return response.json.item;
}

async function join(student, code) {
  return student.request('/api/classes/join', { method: 'POST', body: { code } });
}

async function approve(teacher, classId, userId) {
  return teacher.request(`/api/classes/${classId}/memberships/${userId}`, { method: 'PATCH', body: { status: 'approved' } });
}

async function enroll(teacher, student, classroom) {
  const pending = await join(student, classroom.code);
  assert.equal(pending.status, 200, pending.text);
  const approved = await approve(teacher, classroom.id, student.id);
  assert.equal(approved.status, 200, approved.text);
}

test('teacher creates a real persisted section; join code never reaches non-owners', async (t) => {
  const ctx = await startApp(t);
  const teacher = await signUp(ctx, { role: 'teacher', username: 'ms.rivera', displayName: 'Ms. Rivera' });
  verifyTeacher(ctx, teacher);
  const student = await signUp(ctx, { username: 'ana.lee', displayName: 'Ana Lee' });

  const created = await makeClass(teacher, { timeZone: 'America/New_York', exceptions: [{ date: '2026-11-26', closed: true, note: 'Thanksgiving' }] });
  assert.match(created.code, /^[A-Z2-9]{8}$/);
  assert.equal(created.codeEnabled, true);
  assert.equal(created.archived, false);
  assert.equal(created.campus, 'rdhs');
  assert.equal(created.teacher.displayName, 'Ms. Rivera');
  assert.deepEqual(created.schedule[0], { days: [1, 3], start: '09:00', end: '10:00' });
  assert.equal(created.exceptions.length, 1);
  assert.ok(ctx.app.store.get('classes', created.id), 'class exists in the shared store');

  const teacherList = await teacher.request('/api/classes');
  assert.equal(teacherList.status, 200);
  assert.equal(teacherList.json.items.length, 1);
  assert.equal(teacherList.json.items[0].code, created.code);
  assert.equal(teacherList.json.items[0].pendingCount, 0);

  const studentList = await student.request('/api/classes');
  assert.equal(studentList.status, 200);
  assert.deepEqual(studentList.json.items, []);
  assert.ok(!studentList.text.includes(created.code));

  const detail = await student.request(`/api/classes/${created.id}`);
  assert.equal(detail.status, 403);
  assert.ok(!detail.text.includes(created.code));
});

test('student joins as pending, cannot see class content, and teacher approval verifies but remains revocable', async (t) => {
  const ctx = await startApp(t);
  const teacher = await signUp(ctx, { role: 'teacher', username: 'mr.patel', displayName: 'Mr. Patel' });
  verifyTeacher(ctx, teacher);
  const student = await signUp(ctx, { username: 'sam.r', displayName: 'Sam R' });
  const classroom = await makeClass(teacher);

  const preview = await student.request('/api/classes/preview', { method: 'POST', body: { code: classroom.code.toLowerCase() } });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.json.item.title, 'Algebra I');
  assert.equal(preview.json.item.teacher.displayName, 'Mr. Patel');
  for (const forbidden of ['code', 'roster', 'members', 'codeEnabled']) {
    assert.ok(!(forbidden in preview.json.item), `preview must not expose ${forbidden}`);
  }

  const pending = await join(student, classroom.code);
  assert.equal(pending.status, 200, pending.text);
  assert.equal(pending.json.item.status, 'pending');
  assert.ok(!pending.text.includes(classroom.code));
  assert.equal(student.user.verified, false);

  assert.equal((await student.request(`/api/classes/${classroom.id}`)).status, 403);
  assert.equal((await student.request(`/api/classes/${classroom.id}/posts`)).status, 403);
  assert.equal((await student.request(`/api/classes/${classroom.id}/roster`)).status, 403);

  const list = await student.request('/api/classes');
  assert.equal(list.json.items.length, 1);
  assert.equal(list.json.items[0].membershipStatus, 'pending');
  assert.ok(!list.text.includes(classroom.code));

  const pendingRoster = await teacher.request(`/api/classes/${classroom.id}/roster`);
  assert.equal(pendingRoster.status, 200);
  assert.equal(pendingRoster.json.items.pending.length, 1);
  assert.equal(pendingRoster.json.items.pending[0].displayName, 'Sam R');
  assert.ok(!pendingRoster.text.includes('passwordHash'));
  assert.ok(!pendingRoster.text.includes('recoveryCode'));

  const approved = await approve(teacher, classroom.id, student.id);
  assert.equal(approved.status, 200, approved.text);
  assert.equal(approved.json.item.status, 'approved');
  assert.equal(approved.json.item.verified, true);
  const storedStudent = ctx.app.store.get('users', student.id);
  assert.equal(storedStudent.verified, true);

  const detail = await student.request(`/api/classes/${classroom.id}`);
  assert.equal(detail.status, 200, detail.text);
  assert.equal(detail.json.item.membershipStatus, 'approved');
  assert.equal(detail.json.item.code, undefined);
  assert.equal(detail.json.item.codeEnabled, undefined);

  const roster = await student.request(`/api/classes/${classroom.id}/roster`);
  assert.equal(roster.status, 200);
  assert.deepEqual(roster.json.items.approved.map((entry) => entry.displayName), ['Sam R']);
  assert.equal(roster.json.items.pending.length, 0);
  assert.equal(roster.json.items.approved[0].username, undefined, 'students do not receive usernames');
});

test('teacher removal revokes content immediately and removed students cannot rejoin with the code', async (t) => {
  const ctx = await startApp(t);
  const teacher = await signUp(ctx, { role: 'teacher', username: 'ms.chen', displayName: 'Ms. Chen' });
  verifyTeacher(ctx, teacher);
  const student = await signUp(ctx, { username: 'riley.k', displayName: 'Riley K' });
  const classroom = await makeClass(teacher);
  await enroll(teacher, student, classroom);

  const removed = await teacher.request(`/api/classes/${classroom.id}/memberships/${student.id}`, { method: 'PATCH', body: { status: 'removed' } });
  assert.equal(removed.status, 200, removed.text);
  assert.equal(removed.json.item.status, 'removed');
  assert.equal(ctx.app.store.get('users', student.id).verified, true, 'verification is independent of membership');
  assert.equal((await student.request(`/api/classes/${classroom.id}`)).status, 403);
  assert.equal((await student.request(`/api/classes/${classroom.id}/posts`)).status, 403);
  assert.ok(!(await student.request('/api/classes')).json.items.some((entry) => entry.id === classroom.id));
  const schedule = await student.request('/api/schedule');
  assert.ok(!JSON.stringify(schedule.json).includes(classroom.id));

  const rejoin = await join(student, classroom.code);
  assert.equal(rejoin.status, 403);
  assert.match(rejoin.json.error, /removed/i);

  const reinstated = await approve(teacher, classroom.id, student.id);
  assert.equal(reinstated.status, 200, reinstated.text);
  assert.equal((await student.request(`/api/classes/${classroom.id}`)).status, 200);
});

test('code rotation and disabling close future enrollment without removing existing members', async (t) => {
  const ctx = await startApp(t);
  const teacher = await signUp(ctx, { role: 'teacher', username: 'coach.b', displayName: 'Coach B' });
  verifyTeacher(ctx, teacher);
  const first = await signUp(ctx, { username: 'jordan.p', displayName: 'Jordan P' });
  const second = await signUp(ctx, { username: 'casey.m', displayName: 'Casey M' });
  const classroom = await makeClass(teacher);
  await enroll(teacher, first, classroom);

  const rotated = await teacher.request(`/api/classes/${classroom.id}/code/rotate`, { method: 'POST', body: {} });
  assert.equal(rotated.status, 200, rotated.text);
  assert.notEqual(rotated.json.item.code, classroom.code);
  assert.match(rotated.json.item.code, /^[A-Z2-9]{8}$/);
  assert.equal((await first.request(`/api/classes/${classroom.id}`)).status, 200, 'rotation keeps existing membership');
  assert.equal((await second.request('/api/classes/preview', { method: 'POST', body: { code: classroom.code } })).status, 404);
  const oldJoin = await join(second, classroom.code);
  assert.equal(oldJoin.status, 404);

  const joined = await join(second, rotated.json.item.code);
  assert.equal(joined.status, 200, joined.text);
  const disabled = await teacher.request(`/api/classes/${classroom.id}`, { method: 'PATCH', body: { codeEnabled: false } });
  assert.equal(disabled.status, 200, disabled.text);
  assert.equal(disabled.json.item.codeEnabled, false);
  const third = await signUp(ctx, { username: 'taylor.s', displayName: 'Taylor S' });
  assert.equal((await third.request('/api/classes/preview', { method: 'POST', body: { code: rotated.json.item.code } })).status, 404);
  assert.equal((await join(third, rotated.json.item.code)).status, 404);

  const studentList = await first.request('/api/classes');
  assert.ok(!studentList.text.includes(rotated.json.item.code));
  const studentDetail = await first.request(`/api/classes/${classroom.id}`);
  assert.ok(!studentDetail.text.includes(rotated.json.item.code));
});

test('revoked or unverified teachers cannot list or read class content or receive a join code', async (t) => {
  const ctx = await startApp(t);
  const teacher = await signUp(ctx, { role: 'teacher', username: 'revoked.t', displayName: 'Revoked T' });
  verifyTeacher(ctx, teacher);
  const student = await signUp(ctx, { username: 'present.s', displayName: 'Present S' });
  const classroom = await makeClass(teacher);
  await enroll(teacher, student, classroom);

  const active = ctx.app.store.get('users', teacher.id);
  ctx.app.store.put('users', { ...active, verified: false, approvalStatus: 'pending' });

  const list = await teacher.request('/api/classes');
  assert.equal(list.status, 403, list.text);
  assert.ok(!list.text.includes(classroom.code));
  assert.ok(!list.text.includes('Algebra I'));

  for (const path of [
    `/api/classes/${classroom.id}`,
    `/api/classes/${classroom.id}/roster`,
    `/api/classes/${classroom.id}/posts`,
    `/api/classes/${classroom.id}/reports`
  ]) {
    const response = await teacher.request(path);
    assert.equal(response.status, 403, path);
    assert.ok(!response.text.includes(classroom.code), path);
    assert.ok(!response.text.includes('Algebra I'), path);
  }

  // Restoring verification restores only the verified owner's normal view.
  ctx.app.store.put('users', { ...active, verified: true, approvalStatus: 'approved' });
  const restored = await teacher.request('/api/classes');
  assert.equal(restored.status, 200, restored.text);
  assert.equal(restored.json.items.length, 1);
  assert.equal(restored.json.items[0].code, classroom.code);
});

test('verified admins may disable, rotate and archive a class without receiving its join code', async (t) => {
  const ctx = await startApp(t);
  const owner = await signUp(ctx, { role: 'teacher', username: 'admin.owner', displayName: 'Admin Owner' });
  verifyTeacher(ctx, owner);
  const classroom = await makeClass(owner);
  const admin = await signUp(ctx, { username: 'safe.admin', displayName: 'Safe Admin' });
  const adminRecord = ctx.app.store.get('users', admin.id);
  ctx.app.store.put('users', { ...adminRecord, role: 'admin', verified: true, approvalStatus: 'approved' });

  const disabled = await admin.request(`/api/classes/${classroom.id}`, { method: 'PATCH', body: { codeEnabled: false } });
  assert.equal(disabled.status, 200, disabled.text);
  assert.equal(disabled.json.item.codeEnabled, false);
  assert.equal(disabled.json.item.code, undefined);

  // An admin cannot silently re-enable a code they do not hold or unarchive.
  assert.equal((await admin.request(`/api/classes/${classroom.id}`, { method: 'PATCH', body: { codeEnabled: true } })).status, 403);
  assert.equal((await admin.request(`/api/classes/${classroom.id}`, { method: 'PATCH', body: { archived: false } })).status, 403);

  const rotated = await admin.request(`/api/classes/${classroom.id}/code/rotate`, { method: 'POST', body: {} });
  assert.equal(rotated.status, 200, rotated.text);
  assert.equal(rotated.json.item.code, undefined);
  assert.equal(rotated.json.item.codeEnabled, false);
  assert.ok(rotated.json.item.codeRotatedAt);
  assert.ok(!rotated.text.includes(classroom.code));

  const ownerView = await owner.request(`/api/classes/${classroom.id}`);
  assert.equal(ownerView.status, 200, ownerView.text);
  assert.notEqual(ownerView.json.item.code, classroom.code);
  assert.equal(ownerView.json.item.codeEnabled, false);
  assert.equal((await signUp(ctx, { username: 'old.code', displayName: 'Old Code' }).then((student) =>
    student.request('/api/classes/preview', { method: 'POST', body: { code: classroom.code } }))).status, 404);

  const archived = await admin.request(`/api/classes/${classroom.id}`, { method: 'PATCH', body: { archived: true } });
  assert.equal(archived.status, 200, archived.text);
  assert.equal(archived.json.item.archived, true);
  assert.equal(archived.json.item.codeEnabled, false);
  assert.equal(archived.json.item.code, undefined);
  assert.equal((await admin.request(`/api/classes/${classroom.id}`, { method: 'PATCH', body: { title: 'Admin rename' } })).status, 403);
});

test('a class preview is campus-scoped and a cross-campus code is indistinguishable from an unknown code', async (t) => {
  const ctx = await startApp(t);
  const teacher = await signUp(ctx, { role: 'teacher', username: 'campus.t', displayName: 'Campus T' });
  verifyTeacher(ctx, teacher);
  const sameCampus = await signUp(ctx, { username: 'same.campus', displayName: 'Same Campus' });
  const otherCampus = await signUp(ctx, { username: 'other.campus', displayName: 'Other Campus', campus: 'rdms' });
  const classroom = await makeClass(teacher);

  const visible = await sameCampus.request('/api/classes/preview', { method: 'POST', body: { code: classroom.code } });
  assert.equal(visible.status, 200, visible.text);
  assert.equal(visible.json.item.title, 'Algebra I');

  const crossCampus = await otherCampus.request('/api/classes/preview', { method: 'POST', body: { code: classroom.code } });
  const unknown = await otherCampus.request('/api/classes/preview', { method: 'POST', body: { code: 'ZZZZ2345' } });
  assert.equal(crossCampus.status, 404);
  assert.equal(unknown.status, 404);
  assert.equal(crossCampus.text, unknown.text);
  assert.ok(!crossCampus.text.includes('Algebra I'));
  assert.ok(!crossCampus.text.includes('Campus T'));
});

test('another teacher and ordinary roles cannot read or mutate a section they do not own', async (t) => {
  const ctx = await startApp(t);
  const owner = await signUp(ctx, { role: 'teacher', username: 'owner.t', displayName: 'Owner T' });
  const other = await signUp(ctx, { role: 'teacher', username: 'other.t', displayName: 'Other T' });
  verifyTeacher(ctx, owner);
  verifyTeacher(ctx, other);
  const student = await signUp(ctx, { username: 'nia.w', displayName: 'Nia W' });
  const parent = await signUp(ctx, { role: 'parent', username: 'parent.w', displayName: 'Parent W' });
  const classroom = await makeClass(owner);
  await enroll(owner, student, classroom);

  for (const path of [
    `/api/classes/${classroom.id}`,
    `/api/classes/${classroom.id}/roster`,
    `/api/classes/${classroom.id}/posts`,
    `/api/classes/${classroom.id}/reports`
  ]) {
    assert.equal((await other.request(path)).status, 403, path);
  }
  assert.equal((await other.request(`/api/classes/${classroom.id}`, { method: 'PATCH', body: { title: 'Hijacked' } })).status, 403);
  assert.equal((await other.request(`/api/classes/${classroom.id}/memberships/${student.id}`, { method: 'PATCH', body: { status: 'removed' } })).status, 403);
  assert.equal((await other.request(`/api/classes/${classroom.id}/code/rotate`, { method: 'POST', body: {} })).status, 403);
  assert.deepEqual((await other.request('/api/classes')).json.items, []);

  assert.equal((await parent.request('/api/classes')).status, 403);
  assert.equal((await parent.request('/api/schedule')).status, 403);
  assert.equal((await student.request('/api/classes', { method: 'POST', body: BASE_CLASS })).status, 403);
  assert.equal((await owner.request('/api/classes/join', { method: 'POST', body: { code: classroom.code } })).status, 403);

  const staff = await signUp(ctx, { username: 'school.staff', displayName: 'School Staff' });
  ctx.app.store.put('users', { ...ctx.app.store.get('users', staff.id), role: 'admin', verified: true, approvalStatus: 'approved' });
  const staffList = await staff.request('/api/classes');
  assert.equal(staffList.status, 200);
  assert.equal(staffList.json.items.length, 1);
  assert.equal(staffList.json.items[0].code, undefined);
  assert.equal((await staff.request(`/api/classes/${classroom.id}`)).json.item.code, undefined);
  assert.equal((await staff.request(`/api/classes/${classroom.id}/roster`)).status, 200);
  assert.equal((await staff.request(`/api/classes/${classroom.id}`, { method: 'PATCH', body: { title: 'Admin edit' } })).status, 403);
  assert.equal((await staff.request(`/api/classes/${classroom.id}/reports`)).status, 403);

  const unverified = await signUp(ctx, { role: 'teacher', username: 'new.t', displayName: 'New T' });
  assert.equal((await unverified.request('/api/classes', { method: 'POST', body: BASE_CLASS })).status, 403);
});

test('class announcements are teacher-only; discussions support author delete and teacher moderation', async (t) => {
  const ctx = await startApp(t);
  const teacher = await signUp(ctx, { role: 'teacher', username: 'mr.ade', displayName: 'Mr. Ade' });
  verifyTeacher(ctx, teacher);
  const student = await signUp(ctx, { username: 'lina.g', displayName: 'Lina G' });
  const outsider = await signUp(ctx, { username: 'out.sider', displayName: 'Out Sider' });
  const classroom = await makeClass(teacher);
  await enroll(teacher, student, classroom);

  const announcement = await teacher.request(`/api/classes/${classroom.id}/posts`, { method: 'POST', body: { kind: 'announcement', title: 'Quiz Friday', body: 'Review chapters 3 and 4.' } });
  assert.equal(announcement.status, 200, announcement.text);
  assert.equal(announcement.json.item.kind, 'announcement');
  assert.equal(announcement.json.item.author.displayName, 'Mr. Ade');

  const studentAnnouncement = await student.request(`/api/classes/${classroom.id}/posts`, { method: 'POST', body: { kind: 'announcement', title: 'Fake', body: 'No.' } });
  assert.equal(studentAnnouncement.status, 403);

  const discussion = await student.request(`/api/classes/${classroom.id}/posts`, { method: 'POST', body: { kind: 'discussion', body: 'What section is the quiz on?' } });
  assert.equal(discussion.status, 200, discussion.text);
  assert.equal(discussion.json.item.canDelete, true);

  const outsiderRead = await outsider.request(`/api/classes/${classroom.id}/posts`);
  assert.equal(outsiderRead.status, 403);

  const posts = await student.request(`/api/classes/${classroom.id}/posts`);
  assert.equal(posts.status, 200);
  assert.deepEqual(posts.json.items.map((post) => post.kind).sort(), ['announcement', 'discussion']);
  assert.ok(!posts.text.includes('passwordHash'));

  assert.equal((await student.request(`/api/classes/${classroom.id}/posts/${announcement.json.item.id}`, { method: 'DELETE' })).status, 403);
  assert.equal((await student.request(`/api/classes/${classroom.id}/posts/${discussion.json.item.id}`, { method: 'DELETE' })).status, 200);
  assert.ok(!(await student.request(`/api/classes/${classroom.id}/posts`)).json.items.some((post) => post.id === discussion.json.item.id));

  const secondDiscussion = await student.request(`/api/classes/${classroom.id}/posts`, { method: 'POST', body: { kind: 'discussion', body: 'One more question.' } });
  assert.equal((await teacher.request(`/api/classes/${classroom.id}/posts/${secondDiscussion.json.item.id}`, { method: 'DELETE' })).status, 200);

  assert.equal((await teacher.request(`/api/classes/${classroom.id}/posts`, { method: 'POST', body: { kind: 'discussion', body: '   ' } })).status, 400);
});

test('students can report a post once; only the owner teacher sees and resolves reports without reporter identity', async (t) => {
  const ctx = await startApp(t);
  const teacher = await signUp(ctx, { role: 'teacher', username: 'ms.ward', displayName: 'Ms. Ward' });
  verifyTeacher(ctx, teacher);
  const author = await signUp(ctx, { username: 'author.s', displayName: 'Author S' });
  const reporter = await signUp(ctx, { username: 'reporter.s', displayName: 'Reporter S' });
  const classroom = await makeClass(teacher);
  await enroll(teacher, author, classroom);
  await enroll(teacher, reporter, classroom);

  const post = await author.request(`/api/classes/${classroom.id}/posts`, { method: 'POST', body: { kind: 'discussion', title: 'Lunch', body: 'Unsafe words here.' } });
  assert.equal(post.status, 200, post.text);

  const report = await reporter.request(`/api/classes/${classroom.id}/posts/${post.json.item.id}/report`, { method: 'POST', body: { reason: 'harassment', details: 'Targeted a classmate.' } });
  assert.equal(report.status, 200, report.text);
  assert.equal(report.json.item.status, 'open');
  assert.equal(report.json.item.reporterId, undefined);
  assert.equal((await reporter.request(`/api/classes/${classroom.id}/posts/${post.json.item.id}/report`, { method: 'POST', body: { reason: 'spam' } })).status, 409);
  assert.equal((await reporter.request(`/api/classes/${classroom.id}/reports`)).status, 403);
  assert.equal((await reporter.request(`/api/classes/${classroom.id}/reports/${report.json.item.id}`, { method: 'PATCH', body: { status: 'reviewed' } })).status, 403);
  assert.equal((await reporter.request(`/api/classes/${classroom.id}/posts/${post.json.item.id}/report`, { method: 'POST', body: { reason: 'not-a-reason' } })).status, 400);

  const reports = await teacher.request(`/api/classes/${classroom.id}/reports`);
  assert.equal(reports.status, 200, reports.text);
  assert.equal(reports.json.items.length, 1);
  assert.equal(reports.json.items[0].reason, 'harassment');
  assert.equal(reports.json.items[0].post.author.displayName, 'Author S');
  assert.equal(reports.json.items[0].reporterId, undefined);
  assert.equal(reports.json.items[0].reporter, undefined);
  assert.ok(!reports.text.includes('Reporter S'), 'reporter identity stays private');

  const resolved = await teacher.request(`/api/classes/${classroom.id}/reports/${report.json.item.id}`, { method: 'PATCH', body: { status: 'reviewed', removePost: true } });
  assert.equal(resolved.status, 200, resolved.text);
  assert.equal(resolved.json.item.status, 'reviewed');
  assert.ok(!(await reporter.request(`/api/classes/${classroom.id}/posts`)).json.items.some((entry) => entry.id === post.json.item.id));
  const after = await teacher.request(`/api/classes/${classroom.id}/reports`);
  assert.equal(after.json.items[0].post.deleted, true);
});

test('schedule returns only the viewer’s approved sections, with honest Now/Next fields and no location', async (t) => {
  const ctx = await startApp(t);
  const teacher = await signUp(ctx, { role: 'teacher', username: 'mr.sched', displayName: 'Mr. Sched' });
  verifyTeacher(ctx, teacher);
  const student = await signUp(ctx, { username: 'sched.s', displayName: 'Sched S' });
  const ghost = await signUp(ctx, { username: 'ghost.s', displayName: 'Ghost S' });

  const allDay = await makeClass(teacher, { title: 'Advisory', subject: 'Advisory', period: 'AM', schedule: [{ days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '23:59' }] });
  const noTimes = await makeClass(teacher, { title: 'Independent Study', subject: 'Study', period: 'PM', schedule: [] });
  await enroll(teacher, student, allDay);
  await enroll(teacher, student, noTimes);

  const schedule = await student.request('/api/schedule');
  assert.equal(schedule.status, 200, schedule.text);
  const item = schedule.json.item;
  assert.match(item.asOf, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(item.timeZone, 'America/New_York');
  const current = item.now ?? item.today[0];
  assert.equal(current.classId, allDay.id);
  assert.ok(['now', 'ended'].includes(current.status));
  assert.equal(current.title, 'Advisory');
  for (const forbidden of ['room', 'location', 'attendance', 'present', 'absence']) {
    assert.ok(!(forbidden in current), `schedule must not invent ${forbidden}`);
    assert.ok(!schedule.text.toLowerCase().includes(`"${forbidden}"`));
  }
  assert.ok(!schedule.text.includes(allDay.code));
  assert.ok(!item.today.some((entry) => entry.classId === noTimes.id), 'classes without times are not guessed');

  const teacherSchedule = await teacher.request('/api/schedule');
  assert.equal(teacherSchedule.status, 200);
  const teacherCurrent = teacherSchedule.json.item.now ?? teacherSchedule.json.item.today[0];
  assert.equal(teacherCurrent.classId, allDay.id);
  assert.ok(!teacherSchedule.text.includes(allDay.code));

  const ghostSchedule = await ghost.request('/api/schedule');
  assert.equal(ghostSchedule.json.item.now, null);
  assert.deepEqual(ghostSchedule.json.item.today, []);
});

test('archiving closes content, enrollment and schedule but keeps an owner-visible record', async (t) => {
  const ctx = await startApp(t);
  const teacher = await signUp(ctx, { role: 'teacher', username: 'old.t', displayName: 'Old T' });
  verifyTeacher(ctx, teacher);
  const student = await signUp(ctx, { username: 'arch.s', displayName: 'Arch S' });
  const newcomer = await signUp(ctx, { username: 'new.s', displayName: 'New S' });
  const classroom = await makeClass(teacher);
  await enroll(teacher, student, classroom);

  const archived = await teacher.request(`/api/classes/${classroom.id}`, { method: 'PATCH', body: { archived: true, title: 'Algebra I (2026)' } });
  assert.equal(archived.status, 200, archived.text);
  assert.equal(archived.json.item.archived, true);
  assert.equal((await student.request(`/api/classes/${classroom.id}`)).status, 403);
  assert.equal((await student.request(`/api/classes/${classroom.id}/posts`)).status, 403);
  assert.ok(!(await student.request('/api/classes')).json.items.some((entry) => entry.id === classroom.id));
  assert.ok(!(await student.request('/api/schedule')).text.includes(classroom.id));
  assert.equal((await newcomer.request('/api/classes/preview', { method: 'POST', body: { code: classroom.code } })).status, 404);
  assert.equal((await join(newcomer, classroom.code)).status, 404);

  const ownerView = await teacher.request(`/api/classes/${classroom.id}`);
  assert.equal(ownerView.status, 200);
  assert.equal(ownerView.json.item.code, classroom.code);

  const restored = await teacher.request(`/api/classes/${classroom.id}`, { method: 'PATCH', body: { archived: false } });
  assert.equal(restored.status, 200);
  assert.equal((await student.request(`/api/classes/${classroom.id}`)).status, 200);
});

test('class fields and schedules are validated; unknown fields are rejected', async (t) => {
  const ctx = await startApp(t);
  const teacher = await signUp(ctx, { role: 'teacher', username: 'valid.t', displayName: 'Valid T' });
  verifyTeacher(ctx, teacher);

  const invalidSchedule = await teacher.request('/api/classes', { method: 'POST', body: { ...BASE_CLASS, schedule: [{ days: [7], start: '9:00', end: '08:00' }] } });
  assert.equal(invalidSchedule.status, 400);
  const badZone = await teacher.request('/api/classes', { method: 'POST', body: { ...BASE_CLASS, timeZone: 'Mars/Olympus' } });
  assert.equal(badZone.status, 400);
  const emptyTitle = await teacher.request('/api/classes', { method: 'POST', body: { ...BASE_CLASS, title: '   ' } });
  assert.equal(emptyTitle.status, 400);
  const unknownCreate = await teacher.request('/api/classes', { method: 'POST', body: { ...BASE_CLASS, teacherId: 'someone-else' } });
  assert.equal(unknownCreate.status, 400);

  const classroom = await makeClass(teacher);
  assert.equal((await teacher.request(`/api/classes/${classroom.id}`, { method: 'PATCH', body: { teacherId: 'x' } })).status, 400);
  assert.equal((await teacher.request(`/api/classes/${classroom.id}`, { method: 'PATCH', body: { campus: 'rdms' } })).status, 400);
  assert.equal((await teacher.request(`/api/classes/${classroom.id}`, { method: 'PATCH', body: { schedule: [{ days: [1], start: '10:00', end: '09:00' }] } })).status, 400);
  assert.equal((await teacher.request(`/api/classes/${classroom.id}`, { method: 'PATCH', body: { exceptions: [{ date: '2026-02-30', closed: true }] } })).status, 400);
  assert.equal((await teacher.request(`/api/classes/${classroom.id}`, { method: 'PATCH', body: { title: 'x'.repeat(200) } })).status, 400);
  assert.equal((await teacher.request(`/api/classes/${classroom.id}`, { method: 'PATCH', body: { archived: 'yes' } })).status, 400);
  assert.equal((await teacher.request(`/api/classes/${classroom.id}/memberships/not-a-member`, { method: 'PATCH', body: { status: 'approved' } })).status, 404);
  assert.equal((await teacher.request(`/api/classes/${classroom.id}/memberships/${teacher.id}`, { method: 'PATCH', body: { status: 'approved' } })).status, 404);
  assert.equal((await teacher.request(`/api/classes/${classroom.id}/memberships/whatever`, { method: 'PATCH', body: { status: 'pending' } })).status, 400);
});

test('now/next computation handles school timezone, DST, next day and date exceptions', () => {
  const tz = 'America/New_York';
  const math = {
    id: 'c-math', title: 'Math', subject: 'Math', period: 'P2',
    timeZone: tz, schedule: [{ days: [1], start: '08:00', end: '09:00' }], exceptions: []
  };
  // 2026-03-09 is the Monday after US daylight saving begins (EDT, UTC-4).
  const during = computeNowNext([math], new Date('2026-03-09T12:30:00Z'), tz);
  assert.equal(during.now.classId, 'c-math');
  assert.equal(during.now.start, '08:00');
  assert.equal(during.date, '2026-03-09');
  assert.equal(during.timeZone, tz);

  const before = computeNowNext([math], new Date('2026-03-09T11:30:00Z'), tz);
  assert.equal(before.now, null);
  assert.equal(before.next.classId, 'c-math');
  assert.equal(before.next.start, '08:00');
  assert.equal(before.next.status, 'upcoming');

  const after = computeNowNext([math], new Date('2026-03-09T14:00:00Z'), tz);
  assert.equal(after.now, null);
  assert.equal(after.next.day, '2026-03-16');

  const closed = {
    ...math, exceptions: [{ date: '2026-03-09', closed: true, note: 'Holiday' }]
  };
  const holiday = computeNowNext([closed], new Date('2026-03-09T12:30:00Z'), tz);
  assert.equal(holiday.now, null);
  assert.equal(holiday.today.length, 0);
  assert.equal(holiday.next.day, '2026-03-16');

  const delayed = {
    ...math, exceptions: [{ date: '2026-03-09', start: '10:00', end: '11:00', note: 'Delayed opening' }]
  };
  const later = computeNowNext([delayed], new Date('2026-03-09T12:30:00Z'), tz);
  assert.equal(later.now, null);
  assert.equal(later.next.start, '10:00');
  const inDelay = computeNowNext([delayed], new Date('2026-03-09T14:30:00Z'), tz);
  assert.equal(inDelay.now.start, '10:00');
  assert.equal(inDelay.now.end, '11:00');

  assert.deepEqual(computeNowNext([], new Date('2026-03-09T12:30:00Z'), tz), {
    asOf: '2026-03-09T12:30:00.000Z', timeZone: tz, date: '2026-03-09', now: null, next: null, today: []
  });
});

test('next picks the earliest section and an exception never invents a meeting day', () => {
  const tz = 'America/New_York';
  const monday = [{ days: [1], start: '09:00', end: '10:00' }];
  const first = { id: 'late', title: 'Late', subject: 'Science', period: 'P7', timeZone: tz, schedule: monday, exceptions: [] };
  const second = { id: 'early', title: 'Early', subject: 'Math', period: 'P1', timeZone: tz, schedule: monday, exceptions: [] };
  const sameDay = { ...first, id: 'same', schedule: [{ days: [1], start: '08:00', end: '08:30' }] };
  const result = computeNowNext([first, second, sameDay], new Date('2026-03-09T11:00:00Z'), tz);
  assert.equal(result.next.classId, 'same');
  assert.equal(result.next.start, '08:00');

  const tuesdayException = {
    ...first,
    exceptions: [{ date: '2026-03-10', start: '10:00', end: '11:00' }]
  };
  const noInvented = computeNowNext([tuesdayException], new Date('2026-03-10T13:00:00Z'), tz);
  assert.equal(noInvented.now, null);
  assert.equal(noInvented.today.length, 0);
  assert.equal(noInvented.next.day, '2026-03-16');
});

test('class sections, approved memberships and discussions survive a server restart', async (t) => {
  const dbPath = tempDb();
  const first = await startApp(t, dbPath);
  const teacher = await signUp(first, { role: 'teacher', username: 'persist.t', displayName: 'Persist T' });
  verifyTeacher(first, teacher);
  const student = await signUp(first, { username: 'persist.s', displayName: 'Persist S' });
  const classroom = await makeClass(teacher, { title: 'Persistent Biology', subject: 'Science' });
  await enroll(teacher, student, classroom);
  const post = await student.request(`/api/classes/${classroom.id}/posts`, { method: 'POST', body: { kind: 'discussion', body: 'This must still be here.' } });
  assert.equal(post.status, 200, post.text);

  await new Promise((resolve) => first.app.server.close(resolve));
  first.app.store.close();

  const second = await startApp(t, dbPath);
  const login = await rawRequest(second.base, '/api/auth/login', { method: 'POST', body: { username: 'persist.t', password: PASSWORD } });
  assert.equal(login.status, 200, login.text);
  const session = {
    cookie: cookieFrom(login),
    csrf: login.json.csrfToken,
    async request(path, opts = {}) {
      return rawRequest(second.base, path, {
        ...opts,
        headers: { cookie: this.cookie, 'x-csrf-token': this.csrf, ...(opts.headers || {}) }
      });
    }
  };
  const classes = await session.request('/api/classes');
  assert.equal(classes.status, 200, classes.text);
  assert.equal(classes.json.items[0].code, classroom.code);
  const roster = await session.request(`/api/classes/${classroom.id}/roster`);
  assert.deepEqual(roster.json.items.approved.map((entry) => entry.displayName), ['Persist S']);
  const posts = await session.request(`/api/classes/${classroom.id}/posts`);
  assert.deepEqual(posts.json.items.map((entry) => entry.body), ['This must still be here.']);
});

test('schedule and exception validators reject impossible values and normalize acceptable input', () => {
  assert.deepEqual(validateSchedule([{ days: [1, 5], start: '08:05', end: '09:00' }]), [{ days: [1, 5], start: '08:05', end: '09:00' }]);
  assert.deepEqual(validateSchedule(undefined), []);
  for (const schedule of [
    'nope',
    [{ days: [], start: '08:00', end: '09:00' }],
    [{ days: [1, 1], start: '08:00', end: '09:00' }],
    [{ days: [8], start: '08:00', end: '09:00' }],
    [{ days: [1], start: '8:00', end: '09:00' }],
    [{ days: [1], start: '08:00', end: '08:00' }],
    Array.from({ length: 20 }, () => ({ days: [1], start: '08:00', end: '09:00' }))
  ]) {
    assert.throws(() => validateSchedule(schedule), (error) => error.status === 400, JSON.stringify(schedule));
  }

  assert.deepEqual(validateExceptions([{ date: '2026-11-26', closed: true, note: 'Holiday' }]), [{ date: '2026-11-26', closed: true, note: 'Holiday' }]);
  assert.deepEqual(validateExceptions([{ date: '2026-12-11', start: '10:00', end: '10:45' }]), [{ date: '2026-12-11', closed: false, start: '10:00', end: '10:45' }]);
  for (const exceptions of [
    'nope',
    [{ date: '2026-02-30', closed: true }],
    [{ date: '2026-11-26' }],
    [{ date: '2026-11-26', closed: true }, { date: '2026-11-26', start: '10:00', end: '11:00' }],
    [{ date: '2026-11-26', start: '10:00', end: '09:00' }]
  ]) {
    assert.throws(() => validateExceptions(exceptions), (error) => error.status === 400, JSON.stringify(exceptions));
  }
});
