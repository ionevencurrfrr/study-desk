// Homework, family links and in-app reminders. Real HTTP + real SQLite only.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createApp } from './core.mjs';
import {
  registerHomework,
  schoolDate,
  addDays,
  isValidDateOnly,
  dueBucket
} from './homework.mjs';

const tempDirs = [];
function tempDb() {
  const dir = mkdtempSync(join(tmpdir(), 'study-desk-homework-'));
  tempDirs.push(dir);
  return join(dir, 'community.sqlite');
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

async function startApp(t, options = {}) {
  const app = createApp({ dbPath: options.dbPath ?? tempDb(), register: [registerHomework], ...options });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const ctx = {
    app,
    base,
    request(path, opts = {}) { return rawRequest(base, path, opts); }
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

async function register(ctx, { username, displayName = username, role = 'student', campus = 'rdhs', password = 'correct horse 9' }) {
  const response = await ctx.request('/api/auth/register', {
    method: 'POST',
    body: { username, displayName, password, role, campus, ageBand: '13-17', guardianConsent: true }
  });
  assert.equal(response.status, 200, `register ${username}: ${response.text}`);
  return {
    cookie: cookieFrom(response),
    csrf: response.json.csrfToken,
    user: response.json.user,
    password
  };
}

function client(ctx, session) {
  return (method, path, body) => ctx.request(path, {
    method,
    body,
    headers: {
      ...(session.cookie ? { cookie: session.cookie } : {}),
      ...(session.csrf && method !== 'GET' ? { 'x-csrf-token': session.csrf } : {})
    }
  });
}

async function makeAdmin(ctx) {
  const session = await register(ctx, { username: 'admin.one', displayName: 'Admin One', role: 'student' });
  const stored = ctx.app.store.get('users', session.user.id);
  ctx.app.store.put('users', { ...stored, role: 'admin', verified: true });
  session.user = { ...session.user, role: 'admin', verified: true };
  return session;
}

async function verify(ctx, admin, userId) {
  const response = await client(ctx, admin)('PATCH', `/api/admin/users/${userId}`, { verified: true });
  assert.equal(response.status, 200, response.text);
  return response.json.item;
}

async function seedClass(ctx, { id = 'class-bio', teacherId, campus = 'rdhs', title = 'Biology 2', subject = 'Biology', archived = false }) {
  ctx.app.store.put('classes', {
    id, teacherId, campus, title, subject, period: '2', term: '2026-27',
    code: 'BIO-2', codeEnabled: false, archived, schedule: [], createdAt: new Date().toISOString()
  });
  return id;
}

async function joinClass(ctx, classId, userId, status = 'approved') {
  ctx.app.store.put('memberships', { id: `${classId}:${userId}`, classId, userId, status });
}

async function setupClassroom(t) {
  const ctx = await startApp(t);
  const admin = await makeAdmin(ctx);
  const teacher = await register(ctx, { username: 'teacher.one', displayName: 'Teacher One', role: 'teacher' });
  const student = await register(ctx, { username: 'student.one', displayName: 'Student One' });
  const other = await register(ctx, { username: 'student.two', displayName: 'Student Two' });
  await verify(ctx, admin, teacher.user.id);
  await verify(ctx, admin, student.user.id);
  await verify(ctx, admin, other.user.id);
  const classId = await seedClass(ctx, { teacherId: teacher.user.id });
  await joinClass(ctx, classId, student.user.id);
  return { ctx, admin, teacher, student, other, classId, teacherReq: client(ctx, teacher), studentReq: client(ctx, student), otherReq: client(ctx, other), adminReq: client(ctx, admin) };
}

const TODAY = schoolDate();
const TOMORROW = addDays(TODAY, 1);

// --------------------------------------------------------------- date helpers

test('date-only helpers are timezone-safe in America/New_York across DST', () => {
  assert.equal(schoolDate(new Date('2026-01-01T03:30:00.000Z')), '2025-12-31');
  assert.equal(schoolDate(new Date('2026-01-01T05:30:00.000Z')), '2026-01-01');
  assert.equal(addDays('2026-03-07', 1), '2026-03-08');
  assert.equal(addDays('2026-03-08', 1), '2026-03-09');
  assert.equal(addDays('2026-11-01', 1), '2026-11-02');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(isValidDateOnly('2026-02-29'), false);
  assert.equal(isValidDateOnly('2028-02-29'), true);
  assert.equal(isValidDateOnly('2026-2-9'), false);
  assert.equal(dueBucket('2026-01-01', '2026-01-01'), 'today');
  assert.equal(dueBucket('2026-01-02', '2026-01-01'), 'tomorrow');
  assert.equal(dueBucket('2026-01-03', '2026-01-01'), 'upcoming');
  assert.equal(dueBucket('2025-12-31', '2026-01-01'), 'overdue');
});

// ------------------------------------------------------------ personal privacy

test('personal homework is private to its owner and needs CSRF for writes', async (t) => {
  const ctx = await startApp(t);
  const ana = await register(ctx, { username: 'ana.one', displayName: 'Ana One' });
  const ben = await register(ctx, { username: 'ben.one', displayName: 'Ben One' });
  const anaReq = client(ctx, ana);
  const benReq = client(ctx, ben);

  const created = await anaReq('POST', '/api/homework', {
    title: 'Study for algebra quiz', subject: 'Math', instructions: 'Review chapters 2 and 3.',
    dueDate: TOMORROW
  });
  assert.equal(created.status, 200, created.text);
  assert.equal(created.json.item.kind, 'personal');
  assert.equal(created.json.item.source, 'personal');
  assert.equal(created.json.item.dueStatus, 'tomorrow');

  const anaList = await anaReq('GET', '/api/homework');
  assert.deepEqual(anaList.json.items.map((item) => item.id), [created.json.item.id]);
  const benList = await benReq('GET', '/api/homework');
  assert.deepEqual(benList.json.items, []);
  const benDirect = await benReq('GET', `/api/homework/${created.json.item.id}`);
  assert.equal(benDirect.status, 404);
  assert.equal((await benReq('PATCH', `/api/homework/${created.json.item.id}`, { title: 'Hijacked' })).status, 404);
  assert.equal((await benReq('DELETE', `/api/homework/${created.json.item.id}`)).status, 404);

  const noCsrf = await ctx.request('/api/homework', {
    method: 'POST', headers: { cookie: ana.cookie },
    body: { title: 'No token', dueDate: TOMORROW }
  });
  assert.equal(noCsrf.status, 403);

  const invalidDate = await anaReq('POST', '/api/homework', { title: 'Bad date', dueDate: '2026-02-30' });
  assert.equal(invalidDate.status, 400);
  const missingTitle = await anaReq('POST', '/api/homework', { title: '   ', dueDate: TOMORROW });
  assert.equal(missingTitle.status, 400);
  const classViaPersonal = await anaReq('POST', '/api/homework', { title: 'Sneaky', dueDate: TOMORROW, classId: 'class-x' });
  assert.equal(classViaPersonal.status, 400);

  const edited = await anaReq('PATCH', `/api/homework/${created.json.item.id}`, { title: 'Study for algebra retake', dueDate: addDays(TODAY, 3) });
  assert.equal(edited.status, 200);
  assert.equal(edited.json.item.title, 'Study for algebra retake');
  const removed = await anaReq('DELETE', `/api/homework/${created.json.item.id}`);
  assert.equal(removed.status, 200);
  assert.equal((await anaReq('GET', `/api/homework/${created.json.item.id}`)).status, 404);
});

// --------------------------------------------------------- class assignments

test('verified class teachers assign homework; only approved class members see it', async (t) => {
  const { ctx, adminReq, teacherReq, studentReq, otherReq, student, other, classId, teacher } = await setupClassroom(t);

  const created = await teacherReq('POST', '/api/homework/assignments', {
    classId, title: 'Cell lab write-up', subject: 'Biology',
    instructions: 'Complete the lab questions. Use your own data.', dueDate: TOMORROW
  });
  assert.equal(created.status, 200, created.text);
  assert.equal(created.json.item.kind, 'class');
  assert.equal(created.json.item.source, 'teacher');
  assert.equal(created.json.item.classId, classId);

  const studentList = await studentReq('GET', '/api/homework');
  assert.equal(studentList.json.items.length, 1);
  assert.equal(studentList.json.items[0].id, created.json.item.id);
  assert.equal(studentList.json.items[0].canSubmit, true);
  assert.equal(studentList.json.items[0].submitted, false);
  assert.equal(studentList.json.items[0].done, false);

  const otherList = await otherReq('GET', '/api/homework');
  assert.deepEqual(otherList.json.items, []);
  assert.equal((await otherReq('GET', `/api/homework/${created.json.item.id}`)).status, 404);

  // Verified admins can read class assignments for the school overview but
  // never another user's personal tasks.
  const adminList = await adminReq('GET', '/api/homework');
  assert.deepEqual(adminList.json.items.map((item) => item.id), [created.json.item.id]);

  // A pending membership is not a class membership.
  await joinClass(ctx, classId, other.user.id, 'pending');
  assert.equal((await otherReq('GET', `/api/homework/${created.json.item.id}`)).status, 404);

  // Students cannot create class assignments or write into another teacher's class.
  const studentAssign = await studentReq('POST', '/api/homework/assignments', {
    classId, title: 'Fake assignment', dueDate: TOMORROW
  });
  assert.equal(studentAssign.status, 403);
  const outsiderTeacher = await register(ctx, { username: 'teacher.two', displayName: 'Teacher Two', role: 'teacher' });
  const outsider = client(ctx, outsiderTeacher);
  assert.equal((await outsider('POST', '/api/homework/assignments', {
    classId, title: 'Other teacher', dueDate: TOMORROW
  })).status, 403);

  // Unverified teachers are rejected even if a class claims them as owner.
  const unverified = await register(ctx, { username: 'teacher.three', displayName: 'Teacher Three', role: 'teacher' });
  const unverifiedClass = await seedClass(ctx, { id: 'class-unverified', teacherId: unverified.user.id });
  assert.equal((await client(ctx, unverified)('POST', '/api/homework/assignments', {
    classId: unverifiedClass, title: 'Unverified', dueDate: TOMORROW
  })).status, 403);

  // Owner teacher sees submissions review and can edit/delete. Students cannot edit.
  const studentEdit = await studentReq('PATCH', `/api/homework/${created.json.item.id}`, { title: 'Changed by student' });
  assert.equal(studentEdit.status, 403);
  const teacherEdit = await teacherReq('PATCH', `/api/homework/${created.json.item.id}`, { instructions: 'Complete all lab questions.' });
  assert.equal(teacherEdit.status, 200);
  assert.equal(teacherEdit.json.item.instructions, 'Complete all lab questions.');
  assert.equal((await otherReq('PATCH', `/api/homework/${created.json.item.id}`, { title: 'Nope' })).status, 404);

  // The teacher list contains their assignment, with no student state.
  const teacherList = await teacherReq('GET', '/api/homework');
  assert.equal(teacherList.json.items.length, 1);
  assert.equal(teacherList.json.items[0].done, false);
  assert.equal(teacherList.json.items[0].canReview, true);
});

// ------------------------------------------- done vs submitted vs feedback

test('student done, received submission and teacher feedback stay separate', async (t) => {
  const { teacherReq, studentReq, otherReq, classId, student } = await setupClassroom(t);
  const hw = (await teacherReq('POST', '/api/homework/assignments', {
    classId, title: 'Chapter 5 questions', subject: 'Biology',
    instructions: 'Answer questions 1-8 in complete sentences.', dueDate: addDays(TODAY, 2)
  })).json.item;

  // Done alone does not create a submission.
  const done = await studentReq('PATCH', `/api/homework/${hw.id}/state`, { done: true });
  assert.equal(done.status, 200, done.text);
  assert.equal(done.json.item.done, true);
  assert.equal(done.json.item.submitted, false);
  assert.ok(done.json.item.doneAt);

  // Submission alone does not mark the work done or reviewed.
  const submitted = await studentReq('POST', `/api/homework/${hw.id}/submissions`, {
    text: '1. Mitosis... 2. Meiosis... 3. Both divide... 4-8 answered.'
  });
  assert.equal(submitted.status, 200, submitted.text);
  assert.equal(submitted.json.item.submitted, true);
  assert.equal(submitted.json.item.done, true, 'done was already set independently');
  assert.equal(submitted.json.item.feedback.length, 0);

  const ownBefore = await studentReq('GET', `/api/homework/${hw.id}/submissions`);
  assert.equal(ownBefore.json.items.length, 1);
  assert.equal(ownBefore.json.items[0].student.id, student.user.id);
  assert.match(ownBefore.json.items[0].text, /Mitosis/);

  // Another student cannot review or submit into this state.
  assert.equal((await otherReq('GET', `/api/homework/${hw.id}/submissions`)).status, 404);
  assert.equal((await otherReq('POST', `/api/homework/${hw.id}/submissions`, { text: 'fake' })).status, 404);

  const reviewList = await teacherReq('GET', `/api/homework/${hw.id}/submissions`);
  assert.equal(reviewList.status, 200, reviewList.text);
  assert.equal(reviewList.json.items.length, 1);
  assert.equal(reviewList.json.items[0].done, true);
  assert.equal(reviewList.json.items[0].submitted, true);

  const feedback = await teacherReq('POST', `/api/homework/${hw.id}/feedback`, {
    studentId: student.user.id, text: 'Good detail on meiosis. Add the diagram for question 6.'
  });
  assert.equal(feedback.status, 200, feedback.text);
  const state = (await studentReq('GET', `/api/homework/${hw.id}`)).json.item;
  assert.equal(state.done, true);
  assert.equal(state.submitted, true);
  assert.equal(state.feedback.length, 1);
  assert.match(state.feedback[0].text, /diagram/);
  assert.equal(state.feedback[0].teacherId, (await teacherReq('GET', '/api/auth/me')).json.user.id);

  // Students cannot write feedback to themselves or each other.
  assert.equal((await studentReq('POST', `/api/homework/${hw.id}/feedback`, { studentId: student.user.id, text: 'self' })).status, 403);

  // A fresh submission does not erase done or prior feedback.
  const resubmit = await studentReq('POST', `/api/homework/${hw.id}/submissions`, { text: 'Revised: full answers 1-8.' });
  assert.equal(resubmit.status, 200);
  assert.equal(resubmit.json.item.feedback.length, 1);
  assert.match(resubmit.json.item.submission.text, /Revised/);

  // Personal tasks reject submissions and teacher feedback paths.
  const personal = (await studentReq('POST', '/api/homework', { title: 'Read poem', dueDate: TOMORROW })).json.item;
  assert.equal((await studentReq('POST', `/api/homework/${personal.id}/submissions`, { text: 'nope' })).status, 400);
  assert.equal((await teacherReq('POST', `/api/homework/${personal.id}/feedback`, { studentId: student.user.id, text: 'nope' })).status, 404);
});

// --------------------------------------------------------- due-date filters

test('Today, Due tomorrow, Upcoming and Overdue filters use school-timezone dates', async (t) => {
  const { studentReq, teacherReq, classId } = await setupClassroom(t);
  const make = async (title, dueDate) => {
    const response = await studentReq('POST', '/api/homework', { title, dueDate });
    assert.equal(response.status, 200, response.text);
    return response.json.item.id;
  };
  const overdue = await make('Overdue task', addDays(TODAY, -1));
  const today = await make('Today task', TODAY);
  const tomorrow = await make('Tomorrow task', TOMORROW);
  const upcoming = await make('Upcoming task', addDays(TODAY, 4));
  const assignment = (await teacherReq('POST', '/api/homework/assignments', {
    classId, title: 'Tomorrow assignment', dueDate: TOMORROW
  })).json.item;

  const ids = async (view) => (await studentReq('GET', `/api/homework?view=${view}`)).json.items.map((item) => item.id).sort();
  assert.deepEqual(await ids('overdue'), [overdue]);
  assert.deepEqual(await ids('today'), [today]);
  assert.deepEqual((await ids('tomorrow')).sort(), [tomorrow, assignment.id].sort());
  assert.deepEqual(await ids('upcoming'), [upcoming]);
  assert.deepEqual(await ids('all'), [overdue, today, tomorrow, upcoming, assignment.id].sort());
  assert.equal((await studentReq('GET', '/api/homework?view=not-a-view')).status, 400);

  const classOnly = (await studentReq('GET', `/api/homework?classId=${classId}`)).json.items;
  assert.deepEqual(classOnly.map((item) => item.id), [assignment.id]);
  assert.equal((await studentReq('GET', '/api/homework?classId=class-missing')).status, 404);
});

// ---------------------------------------------------------- family approval

test('family links need verified admin approval, expose only permitted homework, and revocation is immediate', async (t) => {
  const { ctx, admin, adminReq, student, studentReq, teacherReq, classId } = await setupClassroom(t);
  const parent = await register(ctx, { username: 'parent.one', displayName: 'Parent One', role: 'parent' });
  const parentReq = client(ctx, parent);
  const otherParent = await register(ctx, { username: 'parent.two', displayName: 'Parent Two', role: 'parent' });
  const otherParentReq = client(ctx, otherParent);

  const assignment = (await teacherReq('POST', '/api/homework/assignments', {
    classId, title: 'Permitted assignment', subject: 'Biology',
    instructions: 'Read pages 60-70.', dueDate: TOMORROW
  })).json.item;
  const personal = (await studentReq('POST', '/api/homework', {
    title: 'Private journal', subject: 'Personal', instructions: 'Do not share this note.', dueDate: TOMORROW
  })).json.item;
  ctx.app.store.put('notes', { id: 'note-private', ownerId: student.user.id, text: 'private note' });
  ctx.app.store.put('messages', { id: 'message-private', fromId: student.user.id, toId: student.user.id, text: 'private chat' });
  await studentReq('PATCH', `/api/homework/${assignment.id}/state`, { done: true });
  await studentReq('POST', `/api/homework/${assignment.id}/submissions`, { text: 'My lab notes.' });

  // Parent cannot self-claim; a non-student username gets the same neutral
  // pending receipt as an unknown one so the endpoint is not a directory probe.
  assert.equal((await parentReq('POST', '/api/family/requests', { childUsername: 'parent.one' })).status, 400);
  const nonStudentReceipt = await parentReq('POST', '/api/family/requests', { childUsername: 'parent.two' });
  assert.equal(nonStudentReceipt.status, 200, nonStudentReceipt.text);
  assert.equal(nonStudentReceipt.json.item.child, null);
  assert.equal((await studentReq('POST', '/api/family/requests', { childUsername: 'student.one' })).status, 403);

  const request = await parentReq('POST', '/api/family/requests', { childUsername: 'student.one', relationship: 'Parent' });
  assert.equal(request.status, 200, request.text);
  assert.equal(request.json.item.status, 'pending');
  assert.equal(request.json.item.child, null, 'a pending request never discloses the child profile');
  assert.equal(request.json.item.childId, null, 'a pending request never confirms a matching child id');
  assert.equal(request.json.item.targetLabel, 'student.one');

  // Duplicate pending requests are refused.
  assert.equal((await parentReq('POST', '/api/family/requests', { childUsername: 'student.one' })).status, 409);

  // No access before approval; students cannot approve themselves.
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/homework`)).status, 403);
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets`)).status, 403);
  assert.equal((await studentReq('PATCH', `/api/family/requests/${request.json.item.id}`, { status: 'approved' })).status, 403);
  assert.equal((await parentReq('PATCH', `/api/family/requests/${request.json.item.id}`, { status: 'approved' })).status, 403);
  assert.equal((await otherParentReq('GET', '/api/family/requests')).json.items.length, 0);

  const adminRequests = await adminReq('GET', '/api/family/requests?status=pending');
  assert.equal(adminRequests.status, 200);
  assert.equal(adminRequests.json.items.length, 2);
  const reviewed = adminRequests.json.items.find((item) => item.targetLabel === 'student.one');
  assert.equal(reviewed.child.id, student.user.id);
  assert.equal(reviewed.parent.id, parent.user.id);
  assert.ok(!('passwordHash' in reviewed.parent));
  const unmatched = adminRequests.json.items.find((item) => item.targetLabel === 'parent.two');
  assert.equal(unmatched.child, null, 'the admin can review an unmatched request without inventing a child');
  assert.ok(!adminRequests.text.includes('passwordHash'));

  // Approval is the verified-admin authorization and verifies the parent account
  // so access.mjs linkedChild() can grant the approved link.
  const approved = await adminReq('PATCH', `/api/family/requests/${request.json.item.id}`, { status: 'approved' });
  assert.equal(approved.status, 200, approved.text);
  assert.equal(approved.json.item.status, 'approved');
  assert.equal(approved.json.item.approvedBy, admin.user.id);
  assert.equal(approved.json.item.parent.verified, true);
  assert.equal(ctx.app.store.get('users', parent.user.id).verified, true);

  const children = await parentReq('GET', '/api/family/children');
  assert.deepEqual(children.json.items.map((item) => item.child.id), [student.user.id]);

  const homework = await parentReq('GET', `/api/family/children/${student.user.id}/homework`);
  assert.equal(homework.status, 200, homework.text);
  assert.deepEqual(homework.json.items.map((item) => item.id), [assignment.id]);
  assert.equal(homework.json.items[0].done, true);
  assert.equal(homework.json.items[0].submitted, true);
  assert.equal(homework.json.items[0].submissionText, 'My lab notes.');
  assert.equal(homework.json.items[0].title, 'Permitted assignment');
  const payload = JSON.stringify(homework.json);
  assert.ok(!payload.includes('Private journal'));
  assert.ok(!payload.includes('private note'));
  assert.ok(!payload.includes('private chat'));

  const detail = await parentReq('GET', `/api/family/children/${student.user.id}/homework/${assignment.id}`);
  assert.equal(detail.status, 200);
  const privateDetail = await parentReq('GET', `/api/family/children/${student.user.id}/homework/${personal.id}`);
  assert.equal(privateDetail.status, 404);

  // An unrelated parent gets nothing, even if the child is linked elsewhere.
  assert.equal((await otherParentReq('GET', `/api/family/children/${student.user.id}/homework`)).status, 403);
  assert.deepEqual((await otherParentReq('GET', '/api/family/children')).json.items, []);

  // The child sees the guardian link for transparency and can end it.
  const childLinks = await studentReq('GET', '/api/family/links');
  assert.equal(childLinks.status, 200);
  assert.deepEqual(childLinks.json.items.map((item) => item.parent.id), [parent.user.id]);
  assert.equal((await otherParentReq('DELETE', `/api/family/links/${childLinks.json.items[0].id}`)).status, 403);
  const revoked = await studentReq('DELETE', `/api/family/links/${childLinks.json.items[0].id}`);
  assert.equal(revoked.status, 200, revoked.text);
  assert.equal(revoked.json.item.status, 'revoked');

  assert.deepEqual((await parentReq('GET', '/api/family/children')).json.items, []);
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/homework`)).status, 403);
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets`)).status, 403);
  const adminLinks = await adminReq('GET', '/api/family/links?status=revoked');
  assert.equal(adminLinks.json.items.length, 1);

  // A second guardian is approved and then revoked by the admin endpoints.
  const secondRequest = await otherParentReq('POST', '/api/family/requests', { childUsername: 'student.one' });
  assert.equal(secondRequest.status, 200, secondRequest.text);
  assert.equal((await adminReq('PATCH', `/api/family/requests/${secondRequest.json.item.id}`, { status: 'approved' })).status, 200);
  assert.deepEqual((await otherParentReq('GET', '/api/family/children')).json.items.map((item) => item.child.id), [student.user.id]);
  const adminRevoke = await adminReq('PATCH', `/api/family/requests/${secondRequest.json.item.id}`, { status: 'revoked' });
  assert.equal(adminRevoke.status, 200, adminRevoke.text);
  assert.equal(adminRevoke.json.item.status, 'revoked');
  assert.deepEqual((await otherParentReq('GET', '/api/family/children')).json.items, []);
  assert.equal((await otherParentReq('GET', `/api/family/children/${student.user.id}/homework`)).status, 403);
  assert.equal((await adminReq('PATCH', `/api/family/requests/${secondRequest.json.item.id}`, { status: 'approved' })).status, 409);

  // Even a seeded link naming the admin cannot be self-approved.
  ctx.app.store.put('familyLinks', {
    id: 'link-self', parentId: admin.user.id, childId: student.user.id, status: 'pending',
    relationship: '', requestedAt: new Date().toISOString(), approvedAt: null, approvedBy: null
  });
  assert.equal((await adminReq('PATCH', '/api/family/requests/link-self', { status: 'approved' })).status, 400);
});

// ------------------------------------------------ family request privacy

test('pending family receipts are neutral, bounded per parent, and reveal a child only after approval', async (t) => {
  const { ctx, admin, adminReq, student, other } = await setupClassroom(t);
  const parent = await register(ctx, { username: 'pending.parent', displayName: 'Pending Parent', role: 'parent' });
  const parentReq = client(ctx, parent);
  const parentRecord = ctx.app.store.get('users', parent.user.id);
  ctx.app.store.put('users', { ...parentRecord, verified: true, approvalStatus: 'approved' });

  assert.equal((await parentReq('POST', '/api/family/requests', { childUsername: 'pending.parent' })).status, 400);

  const known = await parentReq('POST', '/api/family/requests', { childUsername: 'student.one', relationship: 'Parent' });
  assert.equal(known.status, 200, known.text);
  assert.equal(known.json.item.status, 'pending');
  assert.equal(known.json.item.child, null);
  assert.equal(known.json.item.childId, null);
  assert.equal(known.json.item.targetLabel, 'student.one');
  assert.ok(!known.text.includes('Student One'), 'the child display name is never disclosed before approval');
  assert.ok(!known.text.includes('"passwordHash"'));

  // A nonexistent username and an existing non-student account produce the
  // same pending receipt shape and status as a real student.
  const ghost = await parentReq('POST', '/api/family/requests', { childUsername: 'ghost.child' });
  assert.equal(ghost.status, 200, ghost.text);
  const nonStudent = await parentReq('POST', '/api/family/requests', { childUsername: 'admin.one' });
  assert.equal(nonStudent.status, 200, nonStudent.text);
  assert.deepEqual(Object.keys(known.json.item).sort(), Object.keys(ghost.json.item).sort());
  assert.deepEqual(Object.keys(known.json.item).sort(), Object.keys(nonStudent.json.item).sort());
  for (const receipt of [ghost, nonStudent]) {
    assert.equal(receipt.json.item.child, null);
    assert.equal(receipt.json.item.childId, null);
    assert.equal(receipt.json.item.status, 'pending');
  }
  assert.equal(ghost.json.item.targetLabel, 'ghost.child');
  assert.equal(nonStudent.json.item.targetLabel, 'admin.one');

  // Repeating an existing student or a made-up username is refused identically.
  assert.equal((await parentReq('POST', '/api/family/requests', { childUsername: 'student.one' })).status, 409);
  assert.equal((await parentReq('POST', '/api/family/requests', { childUsername: 'ghost.child' })).status, 409);

  // Five live pending requests per parent; the sixth is bounded even when the
  // target is a real student. A parent may withdraw one to make room.
  assert.equal((await parentReq('POST', '/api/family/requests', { childUsername: 'ghost.two' })).status, 200);
  assert.equal((await parentReq('POST', '/api/family/requests', { childUsername: 'ghost.three' })).status, 200);
  const overUnknown = await parentReq('POST', '/api/family/requests', { childUsername: 'ghost.four' });
  const overKnown = await parentReq('POST', '/api/family/requests', { childUsername: 'student.two' });
  assert.equal(overUnknown.status, 429, overUnknown.text);
  assert.equal(overKnown.status, 429, overKnown.text);
  assert.equal(overUnknown.text, overKnown.text);
  assert.equal((await parentReq('GET', '/api/family/requests?status=pending')).json.items.length, 5);

  // A verified admin reviewing the queue sees a safe profile for a real
  // student and only the submitted label for an unmatched one.
  const review = await adminReq('GET', '/api/family/requests?status=pending');
  assert.equal(review.status, 200, review.text);
  const knownReview = review.json.items.find((item) => item.targetLabel === 'student.one');
  assert.equal(knownReview.child.id, student.user.id);
  assert.equal(knownReview.child.displayName, 'Student One');
  assert.equal(knownReview.child.verified, true);
  const ghostReview = review.json.items.find((item) => item.targetLabel === 'ghost.child');
  assert.equal(ghostReview.child, null);
  assert.ok(!review.text.includes('passwordHash'));

  const withdrawn = await parentReq('DELETE', `/api/family/links/${ghostReview.id}`);
  assert.equal(withdrawn.status, 200, withdrawn.text);
  assert.equal((await parentReq('POST', '/api/family/requests', { childUsername: 'student.two' })).status, 200);

  const approved = await adminReq('PATCH', `/api/family/requests/${known.json.item.id}`, { status: 'approved' });
  assert.equal(approved.status, 200, approved.text);
  assert.equal(approved.json.item.child.id, student.user.id);
  const parentHistory = await parentReq('GET', '/api/family/requests?status=approved');
  assert.deepEqual(parentHistory.json.items.map((item) => item.child.id), [student.user.id]);
  assert.equal((await client(ctx, other)('POST', '/api/family/requests', { childUsername: 'student.one' })).status, 403);
});

// ---------------------------------------------- family route revalidation

test('family homework and quiz routes revalidate the child, membership, class and assignment owner on every read', async (t) => {
  const { ctx, admin, teacher, student, teacherReq, classId } = await setupClassroom(t);
  const parent = await register(ctx, { username: 'guardian.one', displayName: 'Guardian One', role: 'parent' });
  const parentReq = client(ctx, parent);
  await verify(ctx, admin, parent.user.id);
  ctx.app.store.put('familyLinks', {
    id: 'link-revalidate', parentId: parent.user.id, childId: student.user.id,
    status: 'approved', requestedAt: new Date().toISOString(), approvedAt: new Date().toISOString(), approvedBy: admin.user.id
  });

  const assignment = (await teacherReq('POST', '/api/homework/assignments', {
    classId, title: 'Eligible assignment', subject: 'Biology', instructions: 'Read chapter 1.', dueDate: TOMORROW
  })).json.item;
  ctx.app.store.put('sets', {
    id: 'set-eligible', ownerId: teacher.user.id, classId, title: 'Eligible set', subject: 'Biology',
    sourceText: '', cards: [{ id: 'card-1', prompt: 'Q', answer: 'A' }], published: true, version: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  });

  const baseline = await parentReq('GET', `/api/family/children/${student.user.id}/homework`);
  assert.equal(baseline.status, 200, baseline.text);
  assert.deepEqual(baseline.json.items.map((item) => item.id), [assignment.id]);
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets/set-eligible`)).status, 200);

  const originalStudent = ctx.app.store.get('users', student.user.id);
  const originalMembership = ctx.app.store.get('memberships', `${classId}:${student.user.id}`);
  const originalClass = ctx.app.store.get('classes', classId);
  const originalTeacher = ctx.app.store.get('users', teacher.user.id);

  // Revoked child account: the approved parent still sees the child on their
  // family list, but every child homework/quiz route re-checks eligibility.
  ctx.app.store.put('users', { ...originalStudent, verified: false });
  assert.deepEqual(
    (await parentReq('GET', '/api/family/children')).json.items.map((item) => item.child.id),
    [student.user.id]
  );
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/homework`)).status, 403);
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/homework/${assignment.id}`)).status, 403);
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets`)).status, 403);
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets/set-eligible`)).status, 403);
  ctx.app.store.put('users', originalStudent);

  // A stale approved membership row is not enough after removal.
  ctx.app.store.put('memberships', { ...originalMembership, status: 'removed' });
  assert.deepEqual((await parentReq('GET', `/api/family/children/${student.user.id}/homework`)).json.items, []);
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/homework/${assignment.id}`)).status, 404);
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets/set-eligible`)).status, 404);
  ctx.app.store.put('memberships', originalMembership);

  // Archived classes and revoked assignment owners close parent access too.
  ctx.app.store.put('classes', { ...originalClass, archived: true });
  assert.deepEqual((await parentReq('GET', `/api/family/children/${student.user.id}/homework`)).json.items, []);
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets/set-eligible`)).status, 404);
  ctx.app.store.put('classes', originalClass);

  ctx.app.store.put('users', { ...originalTeacher, verified: false });
  assert.deepEqual((await parentReq('GET', `/api/family/children/${student.user.id}/homework`)).json.items, []);
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/homework/${assignment.id}`)).status, 404);
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets`)).json.items.length, 0);
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets/set-eligible`)).status, 404);
});

test('family quiz shares expire after a block, share removal or owner revocation and cannot open drafts', async (t) => {
  const { ctx, admin, teacher, student, classId } = await setupClassroom(t);
  const parent = await register(ctx, { username: 'guardian.quiz', displayName: 'Guardian Quiz', role: 'parent' });
  const parentReq = client(ctx, parent);
  await verify(ctx, admin, parent.user.id);
  ctx.app.store.put('familyLinks', {
    id: 'link-quiz-revalidate', parentId: parent.user.id, childId: student.user.id,
    status: 'approved', requestedAt: new Date().toISOString(), approvedAt: new Date().toISOString(), approvedBy: admin.user.id
  });
  const originalTeacher = ctx.app.store.get('users', teacher.user.id);

  const cards = [{ id: 'card-1', prompt: '2 + 2?', answer: '4' }];
  ctx.app.store.put('sets', {
    id: 'set-direct-child', ownerId: teacher.user.id, classId: null, title: 'Direct child share', subject: 'Math',
    sourceText: '', cards, published: false, version: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  });
  ctx.app.store.put('setShares', { id: `set-direct-child:${student.user.id}`, setId: 'set-direct-child', userId: student.user.id, permission: 'view' });
  ctx.app.store.put('sets', {
    id: 'set-direct-parent', ownerId: teacher.user.id, classId: null, title: 'Direct parent share', subject: 'Math',
    sourceText: '', cards, published: false, version: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  });
  ctx.app.store.put('setShares', { id: `set-direct-parent:${parent.user.id}`, setId: 'set-direct-parent', userId: parent.user.id, permission: 'view' });
  ctx.app.store.put('sets', {
    id: 'set-class-draft-shared', ownerId: teacher.user.id, classId, title: 'Draft never released', subject: 'Biology',
    sourceText: '', cards, published: false, version: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  });
  ctx.app.store.put('setShares', { id: `set-class-draft-shared:${student.user.id}`, setId: 'set-class-draft-shared', userId: student.user.id, permission: 'view' });

  const baseline = await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets`);
  assert.deepEqual(baseline.json.items.map((item) => item.id).sort(), ['set-direct-child', 'set-direct-parent']);

  // A block by the set owner ends both direct shares; unblocking alone must not
  // silently restore a share that the owner already had removed.
  ctx.app.store.put('blocks', { id: 'block-owner-child', fromId: teacher.user.id, toId: student.user.id, createdAt: new Date().toISOString() });
  ctx.app.store.put('blocks', { id: 'block-owner-parent', fromId: teacher.user.id, toId: parent.user.id, createdAt: new Date().toISOString() });
  const blocked = await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets`);
  assert.deepEqual(blocked.json.items, []);
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets/set-direct-child`)).status, 404);
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets/set-direct-parent`)).status, 404);
  ctx.app.store.delete('blocks', 'block-owner-child');
  ctx.app.store.delete('blocks', 'block-owner-parent');

  // Deleting the share is authoritative even while the set remains available.
  ctx.app.store.delete('setShares', `set-direct-child:${student.user.id}`);
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets/set-direct-child`)).status, 404);

  // A revoked set owner invalidates the remaining direct share.
  ctx.app.store.put('users', { ...originalTeacher, verified: false });
  const ownerRevoked = await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets`);
  assert.deepEqual(ownerRevoked.json.items, []);
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets/set-direct-parent`)).status, 404);
  ctx.app.store.put('users', originalTeacher);

  // A class draft shared directly with the child is still a draft.
  const released = await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets`);
  assert.ok(!released.json.items.some((item) => item.id === 'set-class-draft-shared'));
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets/set-class-draft-shared`)).status, 404);

  // A revoked child cannot use the family routes even though the link row and
  // the share rows still exist.
  const originalStudent = ctx.app.store.get('users', student.user.id);
  ctx.app.store.put('users', { ...originalStudent, verified: false });
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets`)).status, 403);
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets/set-direct-parent`)).status, 403);
});

// -------------------------------------------------------------- parent quiz

test('linked parents quiz from permitted published/shared sets with keys, never draft keys', async (t) => {
  const { ctx, admin, teacher, student, classId } = await setupClassroom(t);
  const parent = await register(ctx, { username: 'parent.quiz', displayName: 'Parent Quiz', role: 'parent' });
  const parentReq = client(ctx, parent);
  await verify(ctx, admin, parent.user.id);
  ctx.app.store.put('familyLinks', {
    id: 'link-quiz', parentId: parent.user.id, childId: student.user.id,
    status: 'approved', requestedAt: new Date().toISOString(), approvedAt: new Date().toISOString(), approvedBy: admin.user.id
  });

  const cards = [
    { id: 'card-1', prompt: '2 + 2 = ?', answer: '4' },
    { id: 'card-2', prompt: 'Capital of New Jersey?', answer: 'Trenton' }
  ];
  ctx.app.store.put('sets', {
    id: 'set-published', ownerId: teacher.user.id, classId, title: 'Biology review', subject: 'Biology',
    sourceText: '', cards, published: true, version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  });
  ctx.app.store.put('sets', {
    id: 'set-unpublished', ownerId: teacher.user.id, classId, title: 'Draft test', subject: 'Biology',
    sourceText: '', cards: [{ id: 'draft-1', prompt: 'Secret?', answer: 'Hidden' }], published: false, version: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  });
  ctx.app.store.put('sets', {
    id: 'set-shared', ownerId: teacher.user.id, classId: null, title: 'Shared flashcards', subject: 'Math',
    sourceText: '', cards, published: false, version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  });
  ctx.app.store.put('setShares', { id: 'set-shared:' + student.user.id, setId: 'set-shared', userId: student.user.id, permission: 'view' });
  ctx.app.store.put('sets', {
    id: 'set-draft-key', ownerId: teacher.user.id, classId, title: 'Marked draft', subject: 'Biology',
    sourceText: '', cards: [{ id: 'draft-2', prompt: 'Draft prompt', answer: 'Draft answer' }],
    published: true, draft: true, version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  });

  const list = await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets`);
  assert.equal(list.status, 200, list.text);
  assert.deepEqual(list.json.items.map((item) => item.id).sort(), ['set-published', 'set-shared']);

  const published = await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets/set-published`);
  assert.equal(published.status, 200, published.text);
  assert.equal(published.json.item.keysIncluded, true);
  assert.deepEqual(published.json.item.cards, cards);

  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets/set-unpublished`)).status, 404);
  assert.equal((await parentReq('GET', `/api/family/children/${student.user.id}/quiz-sets/set-draft-key`)).status, 404);

  const checked = await parentReq('POST', `/api/family/children/${student.user.id}/quiz-sets/set-published/check`, {
    answers: [{ cardId: 'card-1', answer: '4' }, { cardId: 'card-2', answer: 'Newark' }]
  });
  assert.equal(checked.status, 200, checked.text);
  assert.deepEqual(checked.json.item.score, { correct: 1, total: 2 });
  assert.deepEqual(checked.json.item.results.map((result) => result.correct), [true, false]);
  assert.equal(checked.json.item.results[1].expected, 'Trenton');
  assert.equal(checked.json.item.keysIncluded, true);

  const attempts = ctx.app.store.list('familyQuizAttempts');
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].parentId, parent.user.id);
  assert.equal(attempts[0].childId, student.user.id);
  assert.equal(attempts[0].correct, 1);

  // No practice event or student score is written by a parent quiz.
  assert.equal(ctx.app.store.list('practiceEvents').length, 0);
});

// ---------------------------------------------------------------- reminders

test('reminder preferences persist and in-app Due tomorrow reminders are honest', async (t) => {
  const { ctx, admin, student, studentReq, teacherReq, classId } = await setupClassroom(t);
  const openTask = (await studentReq('POST', '/api/homework', { title: 'Unfinished tomorrow', dueDate: TOMORROW })).json.item;
  const doneTask = (await studentReq('POST', '/api/homework', { title: 'Done tomorrow', dueDate: TOMORROW })).json.item;
  await studentReq('PATCH', `/api/homework/${doneTask.id}/state`, { done: true });
  await studentReq('POST', '/api/homework', { title: 'Today only', dueDate: TODAY });
  const assignment = (await teacherReq('POST', '/api/homework/assignments', {
    classId, title: 'Open assignment tomorrow', dueDate: TOMORROW
  })).json.item;
  const submittedAssignment = (await teacherReq('POST', '/api/homework/assignments', {
    classId, title: 'Submitted assignment tomorrow', dueDate: TOMORROW
  })).json.item;
  await studentReq('POST', `/api/homework/${submittedAssignment.id}/submissions`, { text: 'Done and sent.' });

  const defaults = await studentReq('GET', '/api/reminders/preferences');
  assert.equal(defaults.status, 200, defaults.text);
  assert.equal(defaults.json.item.inAppDueTomorrow, false);
  assert.equal(defaults.json.item.timezone, 'America/New_York');
  assert.equal(defaults.json.item.digestTime, '19:00');
  assert.equal(defaults.json.delivery.email, false);
  assert.equal(defaults.json.delivery.push, false);
  assert.equal(defaults.json.delivery.inApp, true);

  const disabled = await studentReq('GET', '/api/reminders/due');
  assert.deepEqual(disabled.json.items, []);
  assert.equal(disabled.json.meta.enabled, false);
  assert.equal(disabled.json.meta.date, TOMORROW);
  assert.equal(disabled.json.meta.timezone, 'America/New_York');
  assert.equal(disabled.json.meta.externalDelivery.email, false);

  const updated = await studentReq('PATCH', '/api/reminders/preferences', { inAppDueTomorrow: true, digestTime: '18:45' });
  assert.equal(updated.status, 200, updated.text);
  assert.equal(updated.json.item.inAppDueTomorrow, true);
  assert.equal(updated.json.item.digestTime, '18:45');
  assert.equal((await studentReq('GET', '/api/reminders/preferences')).json.item.inAppDueTomorrow, true);

  const due = await studentReq('GET', '/api/reminders/due');
  assert.equal(due.status, 200, due.text);
  assert.deepEqual(due.json.items.map((item) => item.homeworkId).sort(), [openTask.id, assignment.id].sort());
  assert.ok(!due.json.items.some((item) => item.homeworkId === doneTask.id));
  assert.ok(due.json.items.every((item) => item.dueDate === TOMORROW));
  assert.equal(due.json.meta.externalDelivery.email, false);
  assert.match(due.json.meta.notice, /in-app/i);

  // No fake out-of-app delivery channel.
  const email = await studentReq('PATCH', '/api/reminders/preferences', { email: true });
  assert.equal(email.status, 400);
  assert.match(email.json.error, /not available|provider/i);
  const push = await studentReq('PATCH', '/api/reminders/preferences', { push: true });
  assert.equal(push.status, 400);
  assert.equal((await studentReq('PATCH', '/api/reminders/preferences', { timezone: 'Mars/Olympus' })).status, 400);
  assert.equal((await studentReq('PATCH', '/api/reminders/preferences', { digestTime: '25:00' })).status, 400);

  // A linked parent can receive only their child's permitted unfinished work.
  const parent = await register(ctx, { username: 'parent.remind', displayName: 'Parent Remind', role: 'parent' });
  const parentReq = client(ctx, parent);
  await verify(ctx, admin, parent.user.id);
  ctx.app.store.put('familyLinks', {
    id: 'link-remind', parentId: parent.user.id, childId: student.user.id,
    status: 'approved', requestedAt: new Date().toISOString(), approvedAt: new Date().toISOString(), approvedBy: admin.user.id
  });
  await parentReq('PATCH', '/api/reminders/preferences', { inAppDueTomorrow: true });
  const parentDue = await parentReq('GET', '/api/reminders/due');
  assert.equal(parentDue.status, 200, parentDue.text);
  assert.deepEqual(parentDue.json.items.map((item) => item.homeworkId).sort(), [assignment.id]);
  assert.ok(parentDue.json.items.every((item) => item.childId === student.user.id));
  assert.ok(parentDue.json.items.every((item) => item.childName === 'Student One'));
  assert.ok(!JSON.stringify(parentDue.json).includes('Private journal'));
});

// ---------------------------------------------------------------- checklist

test('guided breakdown is a deterministic rules checklist, not AI, and respects homework access', async (t) => {
  const { ctx, admin, student, studentReq, otherReq, teacherReq, classId } = await setupClassroom(t);
  const hw = (await teacherReq('POST', '/api/homework/assignments', {
    classId, title: 'Photosynthesis worksheet', subject: 'Biology',
    instructions: 'Read pages 40-52. Take notes on the light reactions. Answer questions 1-6.',
    dueDate: TOMORROW
  })).json.item;

  const first = await studentReq('POST', `/api/homework/${hw.id}/breakdown`);
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.item.method, 'rules');
  assert.equal(first.json.item.label, 'Checklist (not AI)');
  assert.match(first.json.item.notice, /fixed rules, not AI/i);
  assert.ok(Array.isArray(first.json.item.steps));
  assert.ok(first.json.item.steps.length >= 3);
  assert.ok(first.json.item.steps.every((step) => step.id && step.text));
  assert.ok(first.json.item.steps.some((step) => step.text.includes('Read pages 40-52.')));
  assert.ok(first.json.item.steps.some((step) => /submitting/i.test(step.text)));

  const second = await studentReq('POST', `/api/homework/${hw.id}/breakdown`);
  assert.deepEqual(second.json.item.steps, first.json.item.steps);
  assert.equal((await otherReq('POST', `/api/homework/${hw.id}/breakdown`)).status, 404);

  const personal = (await studentReq('POST', '/api/homework', {
    title: 'Read poem', subject: 'English', instructions: 'Annotate the poem.', dueDate: TOMORROW
  })).json.item;
  const personalBreakdown = await studentReq('POST', `/api/homework/${personal.id}/breakdown`);
  assert.equal(personalBreakdown.status, 200);
  assert.ok(personalBreakdown.json.item.steps.some((step) => step.text.includes('Annotate the poem.')));

  // A parent's permitted homework view does not grant tutor/checklist access.
  const parent = await register(ctx, { username: 'parent.guide', displayName: 'Parent Guide', role: 'parent' });
  const parentReq = client(ctx, parent);
  await verify(ctx, admin, parent.user.id);
  ctx.app.store.put('familyLinks', {
    id: 'link-guide', parentId: parent.user.id, childId: student.user.id,
    status: 'approved', requestedAt: new Date().toISOString(), approvedAt: new Date().toISOString(), approvedBy: admin.user.id
  });
  assert.equal((await parentReq('POST', `/api/homework/${hw.id}/breakdown`)).status, 404);
});

// ------------------------------------------------------------- persistence

test('homework and reminder preferences persist in real SQLite across restart', async (t) => {
  const dbPath = tempDb();
  const first = createApp({ dbPath, register: [registerHomework] });
  await new Promise((resolve, reject) => {
    first.server.once('error', reject);
    first.server.listen(0, '127.0.0.1', resolve);
  });
  const firstBase = `http://127.0.0.1:${first.server.address().port}`;
  let response = await rawRequest(firstBase, '/api/auth/register', {
    method: 'POST',
    body: { username: 'persist.one', displayName: 'Persist One', password: 'correct horse 9', role: 'student', campus: 'rdhs', ageBand: '13-17', guardianConsent: true }
  });
  const cookie = cookieFrom(response);
  const csrf = response.json.csrfToken;
  response = await rawRequest(firstBase, '/api/homework', {
    method: 'POST',
    body: { title: 'Persisted task', dueDate: TOMORROW },
    headers: { cookie, 'x-csrf-token': csrf }
  });
  assert.equal(response.status, 200, response.text);
  const homeworkId = response.json.item.id;
  response = await rawRequest(firstBase, '/api/reminders/preferences', {
    method: 'PATCH', body: { inAppDueTomorrow: true }, headers: { cookie, 'x-csrf-token': csrf }
  });
  assert.equal(response.status, 200, response.text);
  await new Promise((resolve) => first.server.close(resolve));
  first.store.close();

  const second = createApp({ dbPath, register: [registerHomework] });
  await new Promise((resolve, reject) => {
    second.server.once('error', reject);
    second.server.listen(0, '127.0.0.1', resolve);
  });
  const secondBase = `http://127.0.0.1:${second.server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => {
      if (!second.server.listening) return resolve();
      second.server.close(resolve);
    });
    try { second.store.close(); } catch { /* already closed */ }
  });
  const login = await rawRequest(secondBase, '/api/auth/login', {
    method: 'POST', body: { username: 'persist.one', password: 'correct horse 9' }
  });
  assert.equal(login.status, 200, login.text);
  const secondCookie = cookieFrom(login);
  const list = await rawRequest(secondBase, '/api/homework', { headers: { cookie: secondCookie } });
  assert.deepEqual(list.json.items.map((item) => item.id), [homeworkId]);
  const prefs = await rawRequest(secondBase, '/api/reminders/preferences', { headers: { cookie: secondCookie } });
  assert.equal(prefs.json.item.inAppDueTomorrow, true);
});
