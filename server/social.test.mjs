// Social domain tests. Real HTTP + real SQLite through createApp; no mocks of
// the router, store, access checks or SQLite persistence.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createApp } from './core.mjs';
import { arePeers, registerSocial } from './social.mjs';

const tempDirs = [];
function tempDb() {
  const dir = mkdtempSync(join(tmpdir(), 'study-desk-social-'));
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
  const app = createApp({
    dbPath: options.dbPath ?? ':memory:',
    register: [registerSocial],
    ...options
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
  return { app, base, store: app.store };
}

async function call(ctx, session, path, { method = 'GET', body, headers = {} } = {}) {
  const allHeaders = { ...(session?.cookie ? { cookie: session.cookie } : {}), ...headers };
  if (session?.csrf && method !== 'GET') allHeaders['x-csrf-token'] = session.csrf;
  return rawRequest(ctx.base, path, { method, body, headers: allHeaders });
}

let counter = 0;
function nextName(label) {
  counter += 1;
  return `${label}.${counter}`;
}

async function makeUser(ctx, { label = 'student', displayName = 'Student', role = 'student', campus = 'rdhs' } = {}) {
  const username = nextName(label);
  const body = {
    username,
    displayName,
    password: 'correct horse 9',
    role,
    campus,
    ageBand: role === 'student' ? '13-17' : '18+',
    guardianConsent: true
  };
  const response = await rawRequest(ctx.base, '/api/auth/register', { method: 'POST', body });
  assert.equal(response.status, 200, JSON.stringify(response.json));
  const session = {
    id: response.json.user.id,
    username,
    displayName,
    cookie: cookieFrom(response),
    csrf: response.json.csrfToken
  };
  // Verification is an admin action in production; tests seed it directly.
  const stored = ctx.store.get('users', session.id);
  ctx.store.put('users', { ...stored, verified: true });
  return session;
}

function addClass(ctx, { id, teacherId, campus = 'rdhs', title = 'Biology', subject = 'Science' }) {
  return ctx.store.put('classes', {
    id,
    teacherId,
    campus,
    title,
    subject,
    period: '3',
    term: '2026-27',
    code: `CODE-${id}`,
    codeEnabled: true,
    archived: false,
    schedule: [],
    createdAt: new Date().toISOString()
  });
}

function addMember(ctx, classId, userId, status = 'approved') {
  return ctx.store.put('memberships', {
    id: `${classId}:${userId}`,
    classId,
    userId,
    status
  });
}

async function makeClassmates(ctx, options = {}) {
  const teacher = await makeUser(ctx, { label: 'teacher', displayName: 'Ms. Rivera', role: 'teacher' });
  const a = await makeUser(ctx, { label: 'ana', displayName: options.aName ?? 'Ana Lee' });
  const b = await makeUser(ctx, { label: 'riley', displayName: options.bName ?? 'Riley Chen' });
  const classId = options.classId ?? 'class-bio-3';
  addClass(ctx, { id: classId, teacherId: teacher.id, campus: options.campus ?? 'rdhs' });
  addMember(ctx, classId, a.id);
  addMember(ctx, classId, b.id);
  return { teacher, a, b, classId };
}

async function invite(ctx, from, to, username) {
  return call(ctx, from, '/api/peers/invites', {
    method: 'POST', body: { username: username ?? to.username }
  });
}

async function accept(ctx, session, requestId) {
  return call(ctx, session, `/api/peers/requests/${requestId}/accept`, { method: 'POST', body: {} });
}

async function makePeers(ctx) {
  const group = await makeClassmates(ctx);
  const sent = await invite(ctx, group.a, group.b);
  assert.equal(sent.status, 200, JSON.stringify(sent.json));
  const accepted = await accept(ctx, group.b, sent.json.item.id);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  return { ...group, connectionId: sent.json.item.id };
}

function dtoKeys(value) {
  return Object.keys(value).sort();
}

// --------------------------------------------------------------- connections

test('peer invites use exact username, not a student directory, and require verified classmates', async (t) => {
  const ctx = await startApp(t);
  const group = await makeClassmates(ctx);
  const outsider = await makeUser(ctx, { label: 'outsider', displayName: 'Noah Park' });
  const unverified = await makeUser(ctx, { label: 'pending', displayName: 'Pending Student' });
  ctx.store.put('users', { ...ctx.store.get('users', unverified.id), verified: false });
  addMember(ctx, group.classId, outsider.id, 'pending');

  const anonymous = await rawRequest(ctx.base, '/api/peers');
  assert.equal(anonymous.status, 401);

  // Display names are never searchable; only the exact username identifies a person.
  const byDisplayName = await invite(ctx, group.a, group.b, 'Riley Chen');
  assert.equal(byDisplayName.status, 404);
  assert.match(byDisplayName.json.error, /exact username/i);

  const noClass = await invite(ctx, group.a, outsider);
  assert.equal(noClass.status, 404);

  const pendingTarget = await invite(ctx, group.a, unverified);
  assert.equal(pendingTarget.status, 404);

  const unverifiedCaller = await makeUser(ctx, { label: 'waiting', displayName: 'Waiting Student' });
  ctx.store.put('users', { ...ctx.store.get('users', unverifiedCaller.id), verified: false });
  const unverifiedPeers = await call(ctx, unverifiedCaller, '/api/peers');
  assert.equal(unverifiedPeers.status, 403);

  const self = await invite(ctx, group.a, group.a);
  assert.equal(self.status, 400);

  const teacherCaller = await invite(ctx, group.teacher, group.b);
  assert.equal(teacherCaller.status, 403);
  assert.match(teacherCaller.json.error, /approved students/i);

  const parent = await makeUser(ctx, { label: 'parent', displayName: 'Parent', role: 'parent' });
  const parentCaller = await invite(ctx, parent, group.b);
  assert.equal(parentCaller.status, 403);

  const sent = await invite(ctx, group.a, group.b, group.b.username.toUpperCase());
  assert.equal(sent.status, 200, JSON.stringify(sent.json));
  assert.equal(sent.json.item.status, 'pending');
  assert.equal(sent.json.item.direction, 'outgoing');
  assert.deepEqual(dtoKeys(sent.json.item.peer), ['displayName', 'id']);
  assert.equal(sent.json.item.peer.displayName, 'Riley Chen');
  assert.equal(sent.text.includes(group.b.username), false, 'peer DTO never exposes username');

  const duplicate = await invite(ctx, group.a, group.b);
  assert.equal(duplicate.status, 409);
  assert.match(duplicate.json.error, /pending/i);

  const incoming = await call(ctx, group.b, '/api/peers/requests');
  assert.equal(incoming.status, 200);
  assert.equal(incoming.json.items.length, 1);
  assert.equal(incoming.json.items[0].direction, 'incoming');
  assert.equal(incoming.json.items[0].peer.displayName, 'Ana Lee');

  const outgoing = await call(ctx, group.a, '/api/peers/requests');
  assert.equal(outgoing.json.items[0].direction, 'outgoing');

  // Make the outsider an eligible classmate, but still not the invitation recipient.
  addMember(ctx, group.classId, outsider.id);
  const wrongAccepter = await accept(ctx, outsider, sent.json.item.id);
  assert.equal(wrongAccepter.status, 404);

  const accepted = await accept(ctx, group.b, sent.json.item.id);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  assert.deepEqual(dtoKeys(accepted.json.item), ['displayName', 'id']);
  assert.equal(accepted.json.item.displayName, 'Ana Lee');

  const aPeers = await call(ctx, group.a, '/api/peers');
  assert.equal(aPeers.status, 200);
  assert.equal(aPeers.json.items.length, 1);
  assert.equal(aPeers.json.items[0].displayName, 'Riley Chen');
  assert.equal(aPeers.text.includes(group.b.username), false);
  assert.equal(arePeers(ctx.store, group.a.id, group.b.id), true);
  assert.equal(arePeers(ctx.store, group.a.id, outsider.id), false);

  const noSearch = await call(ctx, group.a, '/api/peers/search?q=riley');
  assert.equal(noSearch.status, 404, 'there is no public student search route');
});

test('mutual acceptance is required before messages and a decline cannot be forced open', async (t) => {
  const ctx = await startApp(t);
  const group = await makeClassmates(ctx);
  const sent = await invite(ctx, group.a, group.b);

  const before = await call(ctx, group.a, `/api/messages/${group.b.id}`, {
    method: 'POST', body: { body: 'Hello before acceptance' }
  });
  assert.equal(before.status, 403);
  assert.match(before.json.error, /accept/i);

  const declined = await call(ctx, group.b, `/api/peers/requests/${sent.json.item.id}/decline`, {
    method: 'POST', body: {}
  });
  assert.equal(declined.status, 200);
  assert.equal(declined.json.item.status, 'declined');

  assert.equal(arePeers(ctx.store, group.a.id, group.b.id), false);
  const retry = await invite(ctx, group.a, group.b);
  assert.equal(retry.status, 409);

  // A reverse invitation is a new invitation, not an automatic acceptance.
  const reverse = await invite(ctx, group.b, group.a);
  assert.equal(reverse.status, 200);
  const accepted = await accept(ctx, group.a, reverse.json.item.id);
  assert.equal(accepted.status, 200);
  assert.equal(arePeers(ctx.store, group.a.id, group.b.id), true);
});

test('messages are private to accepted student peers with bounded bodies and cursor pagination', async (t) => {
  const ctx = await startApp(t);
  const group = await makePeers(ctx);
  const outsider = await makeUser(ctx, { label: 'outsider', displayName: 'Noah Park' });

  const first = await call(ctx, group.a, `/api/messages/${group.b.id}`, {
    method: 'POST', body: { body: 'Are you free to review cells?' }
  });
  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal(first.json.item.fromMe, true);
  assert.equal(first.json.peer.displayName, 'Riley Chen');
  assert.equal(first.text.includes(group.b.username), false);

  const reply = await call(ctx, group.b, `/api/messages/${group.a.id}`, {
    method: 'POST', body: { body: 'Yes, after practice.' }
  });
  assert.equal(reply.status, 200);

  const thread = await call(ctx, group.a, `/api/messages/${group.b.id}`);
  assert.equal(thread.status, 200);
  assert.deepEqual(thread.json.items.map((item) => item.body), [
    'Are you free to review cells?', 'Yes, after practice.'
  ]);
  assert.equal(thread.json.items[0].fromMe, true);
  assert.equal(thread.json.items[1].fromMe, false);
  assert.equal(thread.json.peer.displayName, 'Riley Chen');
  assert.equal(thread.text.includes(group.b.username), false);

  const peerList = await call(ctx, group.b, '/api/peers');
  assert.equal(peerList.json.items[0].unreadCount, 1);
  const read = await call(ctx, group.b, `/api/messages/${group.a.id}/read`, { method: 'POST', body: {} });
  assert.equal(read.status, 200);
  assert.equal(read.json.item.updated, 1);
  const afterRead = await call(ctx, group.b, '/api/peers');
  assert.equal(afterRead.json.items[0].unreadCount, 0);

  const thirdParty = await call(ctx, outsider, `/api/messages/${group.a.id}`);
  assert.equal(thirdParty.status, 403);
  const outsiderSend = await call(ctx, outsider, `/api/messages/${group.a.id}`, {
    method: 'POST', body: { body: 'Let me in.' }
  });
  assert.equal(outsiderSend.status, 403);

  const teacherSend = await call(ctx, group.teacher, `/api/messages/${group.a.id}`, {
    method: 'POST', body: { body: 'Adult to student DM' }
  });
  assert.equal(teacherSend.status, 403);
  assert.match(teacherSend.json.error, /approved students/i);

  const studentToTeacher = await call(ctx, group.a, `/api/messages/${group.teacher.id}`, {
    method: 'POST', body: { body: 'Student to adult DM' }
  });
  assert.equal(studentToTeacher.status, 403);

  const empty = await call(ctx, group.a, `/api/messages/${group.b.id}`, {
    method: 'POST', body: { body: '   ' }
  });
  assert.equal(empty.status, 400);

  const tooLong = await call(ctx, group.a, `/api/messages/${group.b.id}`, {
    method: 'POST', body: { body: 'x'.repeat(2001) }
  });
  assert.equal(tooLong.status, 400);

  await call(ctx, group.a, `/api/messages/${group.b.id}`, {
    method: 'POST', body: { body: 'One more question.' }
  });
  await call(ctx, group.b, `/api/messages/${group.a.id}`, {
    method: 'POST', body: { body: 'Sure, go ahead.' }
  });

  // Deterministic stamps make the newest-first pages unambiguous.
  const stored = ctx.store.list('messages').filter((m) => m.fromId === group.a.id || m.toId === group.a.id);
  stored.sort((left, right) => left.body.localeCompare(right.body));
  stored.forEach((message, index) => {
    ctx.store.put('messages', { ...message, createdAt: `2026-01-01T00:00:0${index}.000Z` });
  });

  const pageOne = await call(ctx, group.a, `/api/messages/${group.b.id}?limit=2`);
  assert.equal(pageOne.status, 200);
  assert.equal(pageOne.json.items.length, 2);
  assert.ok(pageOne.json.nextCursor);
  const pageTwo = await call(ctx, group.a, `/api/messages/${group.b.id}?limit=2&cursor=${encodeURIComponent(pageOne.json.nextCursor)}`);
  assert.equal(pageTwo.status, 200);
  assert.equal(pageTwo.json.items.length, 2);
  assert.equal(pageTwo.json.nextCursor, null);
  const seen = [...pageOne.json.items, ...pageTwo.json.items].map((item) => item.id);
  assert.equal(new Set(seen).size, seen.length, 'pages do not repeat messages');

  const badLimit = await call(ctx, group.a, `/api/messages/${group.b.id}?limit=500`);
  assert.equal(badLimit.status, 400);
  const badCursor = await call(ctx, group.a, `/api/messages/${group.b.id}?cursor=not-a-cursor`);
  assert.equal(badCursor.status, 400);
  const noInbox = await call(ctx, group.a, '/api/messages');
  assert.equal(noInbox.status, 404, 'there is no blanket message inbox');
});

// -------------------------------------------------------------------- blocks

test('blocking immediately stops both message directions and challenges without leaking a directory', async (t) => {
  const ctx = await startApp(t);
  const group = await makePeers(ctx);

  const sent = await call(ctx, group.a, `/api/messages/${group.b.id}`, {
    method: 'POST', body: { body: 'Before block' }
  });
  assert.equal(sent.status, 200);

  const blocked = await call(ctx, group.a, '/api/blocks', {
    method: 'POST', body: { peerId: group.b.id }
  });
  assert.equal(blocked.status, 200, JSON.stringify(blocked.json));
  assert.deepEqual(dtoKeys(blocked.json.item.peer), ['displayName', 'id']);
  assert.equal(blocked.text.includes(group.b.username), false);

  assert.equal(arePeers(ctx.store, group.a.id, group.b.id), false);
  assert.equal(arePeers(ctx.store, group.b.id, group.a.id), false);

  const aToB = await call(ctx, group.a, `/api/messages/${group.b.id}`, {
    method: 'POST', body: { body: 'After block' }
  });
  const bToA = await call(ctx, group.b, `/api/messages/${group.a.id}`, {
    method: 'POST', body: { body: 'After block reverse' }
  });
  assert.equal(aToB.status, 403);
  assert.equal(bToA.status, 403);

  const readThread = await call(ctx, group.b, `/api/messages/${group.a.id}`);
  assert.equal(readThread.status, 403);

  const peers = await call(ctx, group.a, '/api/peers');
  assert.deepEqual(peers.json.items, []);
  const reInvite = await invite(ctx, group.b, group.a);
  assert.equal(reInvite.status, 404, 'blocked users get a neutral not-found response');

  const blockList = await call(ctx, group.a, '/api/blocks');
  assert.equal(blockList.json.items.length, 1);
  assert.equal(blockList.json.items[0].peer.displayName, 'Riley Chen');
  const otherBlockList = await call(ctx, group.b, '/api/blocks');
  assert.deepEqual(otherBlockList.json.items, [], 'blocks are not announced to the blocked person');

  const unblocked = await call(ctx, group.a, `/api/blocks/${group.b.id}`, { method: 'DELETE' });
  assert.equal(unblocked.status, 200);
  assert.equal(arePeers(ctx.store, group.a.id, group.b.id), false);
  const stillBlockedMessages = await call(ctx, group.a, `/api/messages/${group.b.id}`, {
    method: 'POST', body: { body: 'After unblock' }
  });
  assert.equal(stillBlockedMessages.status, 403, 'unblocking does not restore a deleted connection');
  const reinviteAfterUnblock = await invite(ctx, group.a, group.b);
  assert.equal(reinviteAfterUnblock.status, 200);
});

test('a block removes a pending invitation and cannot be accepted', async (t) => {
  const ctx = await startApp(t);
  const group = await makeClassmates(ctx);
  const sent = await invite(ctx, group.a, group.b);
  assert.equal(sent.status, 200);

  const blocked = await call(ctx, group.b, '/api/blocks', {
    method: 'POST', body: { peerId: group.a.id }
  });
  assert.equal(blocked.status, 200);

  const acceptNow = await accept(ctx, group.b, sent.json.item.id);
  assert.equal(acceptNow.status, 404);
  const requests = await call(ctx, group.a, '/api/peers/requests');
  assert.deepEqual(requests.json.items, []);
  assert.equal(arePeers(ctx.store, group.a.id, group.b.id), false);
});

test('accepting an invitation revalidates both current class memberships', async (t) => {
  const ctx = await startApp(t);
  const group = await makeClassmates(ctx);
  const sent = await invite(ctx, group.a, group.b);
  assert.equal(sent.status, 200);

  ctx.store.put('memberships', {
    id: `${group.classId}:${group.b.id}`,
    classId: group.classId,
    userId: group.b.id,
    status: 'removed'
  });
  const stale = await accept(ctx, group.b, sent.json.item.id);
  assert.equal(stale.status, 403);
  assert.match(stale.json.error, /current class|class in common/i);
  assert.equal(arePeers(ctx.store, group.a.id, group.b.id), false);

  addMember(ctx, group.classId, group.b.id);
  const fresh = await accept(ctx, group.b, sent.json.item.id);
  assert.equal(fresh.status, 200);
});

test('peer access requires a current shared approved class, not just any approved class', async (t) => {
  const ctx = await startApp(t);
  const group = await makePeers(ctx);
  const otherClass = 'class-bio-4';
  addClass(ctx, { id: otherClass, teacherId: group.teacher.id, campus: 'rdhs', title: 'Biology 4' });

  // Ana moves to another approved class while Riley stays in the old one.
  ctx.store.put('memberships', {
    id: `${group.classId}:${group.a.id}`,
    classId: group.classId,
    userId: group.a.id,
    status: 'removed'
  });
  addMember(ctx, otherClass, group.a.id);
  assert.equal(arePeers(ctx.store, group.a.id, group.b.id), false,
    'two separate class memberships are not a shared class');
  const peers = await call(ctx, group.a, '/api/peers');
  assert.deepEqual(peers.json.items, []);
  const message = await call(ctx, group.a, `/api/messages/${group.b.id}`, {
    method: 'POST', body: { body: 'Still there?' }
  });
  assert.equal(message.status, 403);

  // Once they share the new class the existing accepted connection works again.
  addMember(ctx, otherClass, group.b.id);
  assert.equal(arePeers(ctx.store, group.a.id, group.b.id), true);
  const reconnected = await call(ctx, group.a, `/api/messages/${group.b.id}`, {
    method: 'POST', body: { body: 'Now we share a class.' }
  });
  assert.equal(reconnected.status, 200, JSON.stringify(reconnected.json));

  // Archived classes do not count as current shared classes. Give each person
  // another approved class so this is not merely a loss-of-approval check.
  const aOnlyClass = 'class-bio-5';
  addClass(ctx, { id: aOnlyClass, teacherId: group.teacher.id, campus: 'rdhs', title: 'Biology 5' });
  addMember(ctx, aOnlyClass, group.a.id);
  ctx.store.put('classes', { ...ctx.store.get('classes', otherClass), archived: true });
  assert.equal(arePeers(ctx.store, group.a.id, group.b.id), false);
  const archivedMessage = await call(ctx, group.a, `/api/messages/${group.b.id}`, {
    method: 'POST', body: { body: 'Archived class.' }
  });
  assert.equal(archivedMessage.status, 403);
});

// ------------------------------------------------------------------- reports

test('reports authorize the source and expose only reported evidence to verified staff', async (t) => {
  const ctx = await startApp(t);
  const group = await makePeers(ctx);
  const otherTeacher = await makeUser(ctx, { label: 'otherteacher', displayName: 'Mr. Shah', role: 'teacher' });
  addClass(ctx, { id: 'class-chem-1', teacherId: otherTeacher.id, title: 'Chemistry' });
  addMember(ctx, 'class-chem-1', group.a.id);
  const admin = await makeUser(ctx, { label: 'admin', displayName: 'Admin', role: 'teacher' });
  ctx.store.put('users', { ...ctx.store.get('users', admin.id), role: 'admin' });

  const bad = await call(ctx, group.a, `/api/messages/${group.b.id}`, {
    method: 'POST', body: { body: 'A message that will be reported.' }
  });
  assert.equal(bad.status, 200);
  await call(ctx, group.b, `/api/messages/${group.a.id}`, {
    method: 'POST', body: { body: 'An unrelated private message.' }
  });

  const outsider = await makeUser(ctx, { label: 'outsider', displayName: 'Noah Park' });
  const outsiderReport = await call(ctx, outsider, '/api/reports', {
    method: 'POST', body: { kind: 'message', sourceId: bad.json.item.id, reason: 'harassment' }
  });
  assert.equal(outsiderReport.status, 404);

  const report = await call(ctx, group.b, '/api/reports', {
    method: 'POST',
    body: { kind: 'message', sourceId: bad.json.item.id, reason: 'harassment', details: 'Unwanted messages.' }
  });
  assert.equal(report.status, 200, JSON.stringify(report.json));
  assert.equal(report.json.item.status, 'open');
  assert.equal(report.json.item.evidence, undefined, 'report receipt does not echo evidence');

  const duplicate = await call(ctx, group.b, '/api/reports', {
    method: 'POST', body: { kind: 'message', sourceId: bad.json.item.id, reason: 'spam' }
  });
  assert.equal(duplicate.status, 409);

  const teacherList = await call(ctx, group.teacher, '/api/reports');
  assert.equal(teacherList.status, 200);
  assert.equal(teacherList.json.items.length, 1);
  assert.equal(teacherList.json.items[0].evidence, undefined, 'list stays metadata-only');
  assert.equal(teacherList.json.items[0].peer ?? null, null);

  const detail = await call(ctx, group.teacher, `/api/reports/${report.json.item.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.json.item.evidence.body, 'A message that will be reported.');
  assert.equal(detail.json.item.evidence.messageId, bad.json.item.id);
  assert.equal(detail.json.item.details, 'Unwanted messages.');
  assert.equal(detail.text.includes('An unrelated private message'), false,
    'a report exposes only the reported message, never the conversation');

  const unrelated = await call(ctx, otherTeacher, '/api/reports');
  assert.deepEqual(unrelated.json.items, []);
  const unrelatedDetail = await call(ctx, otherTeacher, `/api/reports/${report.json.item.id}`);
  assert.equal(unrelatedDetail.status, 404);

  const studentList = await call(ctx, group.a, '/api/reports');
  assert.equal(studentList.status, 403);

  const adminList = await call(ctx, admin, '/api/reports');
  assert.equal(adminList.status, 200);
  assert.equal(adminList.json.items.length, 1);
  const adminDetail = await call(ctx, admin, `/api/reports/${report.json.item.id}`);
  assert.equal(adminDetail.status, 200);

  const resolved = await call(ctx, group.teacher, `/api/reports/${report.json.item.id}`, {
    method: 'PATCH', body: { status: 'reviewed' }
  });
  assert.equal(resolved.status, 200);
  assert.equal(resolved.json.item.status, 'reviewed');
  const badStatus = await call(ctx, group.teacher, `/api/reports/${report.json.item.id}`, {
    method: 'PATCH', body: { status: 'ignored' }
  });
  assert.equal(badStatus.status, 400);
});

test('teacher-facing reports omit reporter identity from metadata and evidence', async (t) => {
  const ctx = await startApp(t);
  const group = await makePeers(ctx);
  const admin = await makeUser(ctx, { label: 'admin', displayName: 'Admin', role: 'teacher' });
  ctx.store.put('users', { ...ctx.store.get('users', admin.id), role: 'admin' });

  const message = await call(ctx, group.a, `/api/messages/${group.b.id}`, {
    method: 'POST', body: { body: 'Reported message body.' }
  });
  assert.equal(message.status, 200);

  const report = await call(ctx, group.b, '/api/reports', {
    method: 'POST',
    body: { kind: 'message', sourceId: message.json.item.id, reason: 'harassment', details: 'Please review.' }
  });
  assert.equal(report.status, 200, JSON.stringify(report.json));

  const list = await call(ctx, group.teacher, '/api/reports');
  assert.equal(list.status, 200);
  assert.equal(list.json.items.length, 1);
  assert.equal('reporter' in list.json.items[0], false);
  assert.equal('reporterId' in list.json.items[0], false);
  assert.equal(list.text.includes(group.b.displayName), false);

  const detail = await call(ctx, group.teacher, `/api/reports/${report.json.item.id}`);
  assert.equal(detail.status, 200);
  assert.equal('reporter' in detail.json.item, false);
  assert.equal('reporterId' in detail.json.item, false);
  // Riley reported Ana's message, so the recipient side of the evidence would
  // identify the reporter. Only the sender and reported body remain.
  assert.equal(detail.json.item.evidence.from.displayName, 'Ana Lee');
  assert.equal(detail.json.item.evidence.to, undefined);
  assert.equal(detail.text.includes(group.b.displayName), false);

  const adminDetail = await call(ctx, admin, `/api/reports/${report.json.item.id}`);
  assert.equal(adminDetail.status, 200);
  assert.equal('reporter' in adminDetail.json.item, false);
  assert.equal(adminDetail.text.includes(group.b.displayName), false,
    'reporter identity is omitted consistently, including for admins');
});

test('set reports require the reporter to have real access to the set', async (t) => {
  const ctx = await startApp(t);
  const group = await makePeers(ctx);
  const set = ctx.store.put('sets', {
    id: 'set-cells-1',
    ownerId: group.a.id,
    classId: group.classId,
    title: 'Cell Review',
    subject: 'Biology',
    sourceText: 'Cells are the basic unit of life.',
    cards: [{ id: 'card-1', prompt: 'Powerhouse of the cell?', answer: 'Mitochondria' }],
    published: true,
    version: 1,
    createdAt: new Date().toISOString()
  });
  const privateSet = ctx.store.put('sets', {
    id: 'set-private-1',
    ownerId: group.a.id,
    classId: null,
    title: 'Private Notes',
    subject: 'Biology',
    sourceText: '',
    cards: [],
    published: false,
    version: 1,
    createdAt: new Date().toISOString()
  });

  const allowed = await call(ctx, group.b, '/api/reports', {
    method: 'POST', body: { kind: 'set', sourceId: set.id, reason: 'unsafe' }
  });
  assert.equal(allowed.status, 200, JSON.stringify(allowed.json));

  const denied = await call(ctx, group.b, '/api/reports', {
    method: 'POST', body: { kind: 'set', sourceId: privateSet.id, reason: 'unsafe' }
  });
  assert.equal(denied.status, 404);

  const noSet = await call(ctx, group.b, '/api/reports', {
    method: 'POST', body: { kind: 'set', sourceId: 'missing-set', reason: 'unsafe' }
  });
  assert.equal(noSet.status, 404);

  const detail = await call(ctx, group.teacher, `/api/reports/${allowed.json.item.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.json.item.evidence.title, 'Cell Review');
  assert.equal(detail.json.item.evidence.owner.displayName, 'Ana Lee');
  assert.equal(detail.json.item.classId, group.classId);

  const badKind = await call(ctx, group.b, '/api/reports', {
    method: 'POST', body: { kind: 'email', sourceId: set.id, reason: 'spam' }
  });
  assert.equal(badKind.status, 400);
});

test('set report sources do not bypass revoked shares, removed membership or a block', async (t) => {
  const ctx = await startApp(t);
  const group = await makePeers(ctx);
  const makeSet = (id, overrides = {}) => ctx.store.put('sets', {
    id,
    ownerId: group.a.id,
    classId: null,
    title: id,
    subject: 'Biology',
    sourceText: '',
    cards: [],
    published: false,
    version: 1,
    createdAt: new Date().toISOString(),
    ...overrides
  });
  const share = (setId) => ctx.store.put('setShares', {
    id: `${setId}:${group.b.id}`,
    setId,
    userId: group.b.id,
    permission: 'view',
    sharedBy: group.a.id,
    createdAt: new Date().toISOString()
  });

  makeSet('set-live-share');
  share('set-live-share');
  const live = await call(ctx, group.b, '/api/reports', {
    method: 'POST', body: { kind: 'set', sourceId: 'set-live-share', reason: 'unsafe' }
  });
  assert.equal(live.status, 200, JSON.stringify(live.json));

  makeSet('set-revoked-share');
  const revoked = share('set-revoked-share');
  ctx.store.delete('setShares', revoked.id);
  const afterRevoke = await call(ctx, group.b, '/api/reports', {
    method: 'POST', body: { kind: 'set', sourceId: 'set-revoked-share', reason: 'unsafe' }
  });
  assert.equal(afterRevoke.status, 404);

  makeSet('set-published', {
    ownerId: group.teacher.id,
    classId: group.classId,
    published: true
  });
  ctx.store.put('memberships', {
    id: `${group.classId}:${group.b.id}`,
    classId: group.classId,
    userId: group.b.id,
    status: 'removed'
  });
  const afterClassRemoval = await call(ctx, group.b, '/api/reports', {
    method: 'POST', body: { kind: 'set', sourceId: 'set-published', reason: 'unsafe' }
  });
  assert.equal(afterClassRemoval.status, 404);
  addMember(ctx, group.classId, group.b.id);
  const backInClass = await call(ctx, group.b, '/api/reports', {
    method: 'POST', body: { kind: 'set', sourceId: 'set-published', reason: 'unsafe' }
  });
  assert.equal(backInClass.status, 200, JSON.stringify(backInClass.json));

  // A share also dies when the owner moves to a different approved class and
  // the two students no longer share one.
  const movedClass = 'class-bio-6';
  addClass(ctx, { id: movedClass, teacherId: group.teacher.id, campus: 'rdhs', title: 'Biology 6' });
  makeSet('set-class-moved');
  share('set-class-moved');
  ctx.store.put('memberships', {
    id: `${group.classId}:${group.a.id}`,
    classId: group.classId,
    userId: group.a.id,
    status: 'removed'
  });
  addMember(ctx, movedClass, group.a.id);
  const afterClassMove = await call(ctx, group.b, '/api/reports', {
    method: 'POST', body: { kind: 'set', sourceId: 'set-class-moved', reason: 'unsafe' }
  });
  assert.equal(afterClassMove.status, 404);
  addMember(ctx, group.classId, group.a.id);
  ctx.store.put('memberships', {
    id: `${movedClass}:${group.a.id}`,
    classId: movedClass,
    userId: group.a.id,
    status: 'removed'
  });

  // A share is a relationship. A block in either direction revokes report
  // access to the owner's set immediately, even if the share row remains.
  makeSet('set-blocked-owner');
  share('set-blocked-owner');
  const blocked = await call(ctx, group.a, '/api/blocks', {
    method: 'POST', body: { peerId: group.b.id }
  });
  assert.equal(blocked.status, 200, JSON.stringify(blocked.json));
  const afterBlock = await call(ctx, group.b, '/api/reports', {
    method: 'POST', body: { kind: 'set', sourceId: 'set-blocked-owner', reason: 'unsafe' }
  });
  assert.equal(afterBlock.status, 404);
});

test('class post reports are limited to posts in a class the reporter can access', async (t) => {
  const ctx = await startApp(t);
  const group = await makePeers(ctx);
  const post = ctx.store.put('classPosts', {
    id: 'post-1',
    classId: group.classId,
    authorId: group.b.id,
    title: 'Study plan',
    body: 'A class post that may need moderation.',
    createdAt: new Date().toISOString()
  });
  const otherPost = ctx.store.put('classPosts', {
    id: 'post-2',
    classId: 'class-not-mine',
    authorId: group.b.id,
    title: 'Elsewhere',
    body: 'Not visible to Ana.',
    createdAt: new Date().toISOString()
  });

  const ok = await call(ctx, group.a, '/api/reports', {
    method: 'POST', body: { kind: 'classPost', sourceId: post.id, reason: 'bullying' }
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  const denied = await call(ctx, group.a, '/api/reports', {
    method: 'POST', body: { kind: 'classPost', sourceId: otherPost.id, reason: 'bullying' }
  });
  assert.equal(denied.status, 404);

  const detail = await call(ctx, group.teacher, `/api/reports/${ok.json.item.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.json.item.evidence.title, 'Study plan');
  assert.equal(detail.json.item.evidence.author.displayName, 'Riley Chen');
});

// -------------------------------------------------------------- leaderboard

function addPractice(ctx, overrides) {
  const base = {
    id: `event-${Math.random().toString(16).slice(2)}`,
    userId: null,
    setId: 'set-1',
    classId: 'class-bio-3',
    correct: 0,
    total: 10,
    createdAt: new Date().toISOString()
  };
  return ctx.store.put('practiceEvents', { ...base, ...overrides });
}

test('leaderboard is opt-in, class-only, participation-bounded per set/day and never a grade ranking', async (t) => {
  const ctx = await startApp(t);
  const group = await makePeers(ctx);
  const optedOut = await makeUser(ctx, { label: 'casey', displayName: 'Casey Wu' });
  const outsider = await makeUser(ctx, { label: 'outsider', displayName: 'Noah Park' });
  addMember(ctx, group.classId, optedOut.id);

  ctx.store.put('users', { ...ctx.store.get('users', group.a.id), leaderboardOptIn: true });
  ctx.store.put('users', { ...ctx.store.get('users', group.b.id), leaderboardOptIn: true });

  const day = (offset) => new Date(Date.now() - offset * 24 * 60 * 60 * 1000).toISOString();
  ctx.store.put('sets', {
    id: 'set-1', ownerId: group.teacher.id, classId: group.classId, title: 'Cells', subject: 'Biology',
    sourceText: '', cards: [], published: true, version: 1, createdAt: day(0)
  });
  ctx.store.put('sets', {
    id: 'set-2', ownerId: group.teacher.id, classId: group.classId, title: 'Genetics', subject: 'Biology',
    sourceText: '', cards: [], published: true, version: 1, createdAt: day(0)
  });

  // Ana: 100 + 100 on the same set/day stays capped at 100, plus another set and another day.
  addPractice(ctx, { userId: group.a.id, setId: 'set-1', correct: 10, total: 10, createdAt: day(1) });
  addPractice(ctx, { userId: group.a.id, setId: 'set-1', correct: 10, total: 10, createdAt: day(1) });
  addPractice(ctx, { userId: group.a.id, setId: 'set-2', correct: 10, total: 10, createdAt: day(1) });
  addPractice(ctx, { userId: group.a.id, setId: 'set-1', correct: 8, total: 10, createdAt: day(2) });
  // Null class falls back to the set's class.
  addPractice(ctx, { userId: group.a.id, setId: 'set-1', classId: null, correct: 7, total: 10, createdAt: day(2) });
  // Riley: 50 points.
  addPractice(ctx, { userId: group.b.id, setId: 'set-1', correct: 5, total: 10, createdAt: day(1) });
  // Opted-out Casey has practice but no entry.
  addPractice(ctx, { userId: optedOut.id, setId: 'set-1', correct: 10, total: 10, createdAt: day(1) });
  // An outsider's event for this class id must not appear.
  addPractice(ctx, { userId: outsider.id, setId: 'set-1', correct: 10, total: 10, createdAt: day(1) });
  // Old and another class's practice do not count.
  addPractice(ctx, { userId: group.b.id, setId: 'set-1', correct: 10, total: 10, createdAt: day(40) });
  addPractice(ctx, { userId: group.b.id, setId: 'set-9', classId: 'class-chem-1', correct: 10, total: 10, createdAt: day(1) });

  const board = await call(ctx, group.a, `/api/leaderboard?classId=${group.classId}&days=7`);
  assert.equal(board.status, 200, JSON.stringify(board.json));
  assert.equal(board.json.items.length, 2);
  assert.equal(board.json.items[0].displayName, 'Ana Lee');
  assert.equal(board.json.items[0].points, 30);
  assert.equal(board.json.items[0].practiceCount, 3);
  assert.equal(board.json.items[0].rank, 1);
  assert.equal(board.json.items[1].displayName, 'Riley Chen');
  assert.equal(board.json.items[1].points, 10);
  assert.equal(board.json.items[1].practiceCount, 1);
  assert.equal(board.json.items[1].rank, 2);
  assert.equal(board.json.items.every((entry) => !('grade' in entry) && !('gpa' in entry) && !('schoolGrade' in entry)), true);
  assert.match(board.json.notice, /not grades/i);
  assert.equal(board.json.items.some((entry) => entry.displayName === 'Casey Wu'), false);
  assert.equal(board.json.items.some((entry) => entry.displayName === 'Noah Park'), false);

  // Ana's distinct eligible set-days: day1/set1, day1/set2 and day2/set1.
  // Repeats and accuracy do not add credit.
  assert.equal(30, 3 * 10);

  const classes = await call(ctx, group.a, '/api/leaderboard/classes');
  assert.equal(classes.status, 200);
  assert.deepEqual(classes.json.items.map((item) => item.id), [group.classId]);

  const outsiderView = await call(ctx, outsider, `/api/leaderboard?classId=${group.classId}`);
  assert.equal(outsiderView.status, 403);

  const parent = await makeUser(ctx, { label: 'parent', displayName: 'Parent', role: 'parent' });
  const parentView = await call(ctx, parent, `/api/leaderboard?classId=${group.classId}`);
  assert.equal(parentView.status, 403);
  const teacherClasses = await call(ctx, group.teacher, '/api/leaderboard/classes');
  assert.equal(teacherClasses.status, 403);

  const noClass = await call(ctx, group.a, '/api/leaderboard');
  assert.equal(noClass.status, 400);

  const badDays = await call(ctx, group.a, `/api/leaderboard?classId=${group.classId}&days=400`);
  assert.equal(badDays.status, 400);

  const writeAttempt = await call(ctx, group.a, '/api/leaderboard', {
    method: 'POST', body: { points: 99999 }
  });
  assert.equal(writeAttempt.status, 405, 'client XP cannot be submitted');

  // Opting out removes a student immediately, without affecting anyone else.
  const optOut = await call(ctx, group.a, '/api/me', { method: 'PATCH', body: { leaderboardOptIn: false } });
  assert.equal(optOut.status, 200);
  const afterOptOut = await call(ctx, group.b, `/api/leaderboard?classId=${group.classId}`);
  assert.equal(afterOptOut.json.items.some((entry) => entry.displayName === 'Ana Lee'), false);
});

test('leaderboard shows a helpful empty state and the viewer standing', async (t) => {
  const ctx = await startApp(t);
  const group = await makePeers(ctx);
  const board = await call(ctx, group.a, `/api/leaderboard?classId=${group.classId}`);
  assert.equal(board.status, 200);
  assert.deepEqual(board.json.items, []);
  assert.equal(board.json.me.optedIn, false);
  assert.equal(board.json.me.points, 0);
});

test('a block immediately hides the other person from the viewer-specific leaderboard', async (t) => {
  const ctx = await startApp(t);
  const group = await makePeers(ctx);
  const third = await makeUser(ctx, { label: 'third', displayName: 'Casey Wu' });
  addMember(ctx, group.classId, third.id);
  ctx.store.put('users', { ...ctx.store.get('users', group.a.id), leaderboardOptIn: true });
  ctx.store.put('users', { ...ctx.store.get('users', group.b.id), leaderboardOptIn: true });

  addPractice(ctx, { userId: group.a.id, setId: 'board-a', correct: 10, total: 10 });
  addPractice(ctx, { userId: group.b.id, setId: 'board-b', correct: 10, total: 10 });

  const before = await call(ctx, third, `/api/leaderboard?classId=${group.classId}`);
  assert.deepEqual(before.json.items.map((entry) => entry.displayName).sort(), ['Ana Lee', 'Riley Chen']);

  const blocked = await call(ctx, group.a, '/api/blocks', {
    method: 'POST', body: { peerId: group.b.id }
  });
  assert.equal(blocked.status, 200, JSON.stringify(blocked.json));
  assert.equal(arePeers(ctx.store, group.a.id, group.b.id), false);
  assert.equal(arePeers(ctx.store, group.b.id, group.a.id), false);
  assert.deepEqual((await call(ctx, group.a, '/api/peers')).json.items, []);
  assert.deepEqual((await call(ctx, group.b, '/api/peers')).json.items, []);

  const aView = await call(ctx, group.a, `/api/leaderboard?classId=${group.classId}`);
  assert.deepEqual(aView.json.items.map((entry) => entry.displayName), ['Ana Lee']);
  const bView = await call(ctx, group.b, `/api/leaderboard?classId=${group.classId}`);
  assert.deepEqual(bView.json.items.map((entry) => entry.displayName), ['Riley Chen']);
  // The block is viewer-specific: a third classmate's board still shows both.
  const thirdView = await call(ctx, third, `/api/leaderboard?classId=${group.classId}`);
  assert.deepEqual(thirdView.json.items.map((entry) => entry.displayName).sort(), ['Ana Lee', 'Riley Chen']);
});

test('leaderboard counts distinct capped set-days and ignores replay count and accuracy', async (t) => {
  const ctx = await startApp(t);
  const group = await makePeers(ctx);
  ctx.store.put('users', { ...ctx.store.get('users', group.a.id), leaderboardOptIn: true });
  ctx.store.put('users', { ...ctx.store.get('users', group.b.id), leaderboardOptIn: true });
  const day = (offset) => new Date(Date.now() - offset * 24 * 60 * 60 * 1000).toISOString();

  // Ana repeats one set/day three times; Riley repeats another set/day eight
  // times. Both have one capped eligible set-day, whatever their accuracy.
  for (const correct of [0, 5, 10]) {
    addPractice(ctx, { userId: group.a.id, setId: 'repeat-a', correct, total: 10, createdAt: day(1) });
  }
  for (let index = 0; index < 8; index += 1) {
    addPractice(ctx, { userId: group.b.id, setId: 'repeat-b', correct: index, total: 10, createdAt: day(1) });
  }

  const tied = await call(ctx, group.a, `/api/leaderboard?classId=${group.classId}&days=7`);
  assert.equal(tied.status, 200, JSON.stringify(tied.json));
  assert.deepEqual(tied.json.items.map((entry) => [entry.displayName, entry.points, entry.practiceCount, entry.rank]), [
    ['Ana Lee', 10, 1, 1],
    ['Riley Chen', 10, 1, 1]
  ]);
  assert.match(tied.json.notice, /fixed activity credit/i);
  assert.match(tied.json.notice, /repeating the same set/i);

  // Twelve more distinct set-days. The board credits at most 10 set-days and
  // practiceCount reflects that capped count, not the 15 stored events.
  for (const setId of ['bulk-1', 'bulk-2', 'bulk-3', 'bulk-4']) {
    for (const offset of [1, 2, 3]) {
      addPractice(ctx, { userId: group.a.id, setId, correct: 10, total: 10, createdAt: day(offset) });
    }
  }
  const capped = await call(ctx, group.a, `/api/leaderboard?classId=${group.classId}&days=7`);
  assert.equal(capped.json.items[0].displayName, 'Ana Lee');
  assert.equal(capped.json.items[0].points, 100);
  assert.equal(capped.json.items[0].practiceCount, 10);
  assert.equal(capped.json.me.points, 100);
  assert.equal(capped.json.me.practiceCount, 10);
});

// ------------------------------------------------------------ arePeers rules

test('arePeers requires accepted peers, no block and current approved student status', async (t) => {
  const ctx = await startApp(t);
  const group = await makePeers(ctx);
  assert.equal(arePeers(ctx.store, group.a.id, group.b.id), true);
  assert.equal(arePeers(ctx.store, group.a, group.b), true, 'accepts user objects too');
  assert.equal(arePeers(ctx.store, group.a.id, group.a.id), false);
  assert.equal(arePeers(ctx.store, group.a.id, 'missing'), false);

  ctx.store.put('memberships', { id: `${group.classId}:${group.b.id}`, classId: group.classId, userId: group.b.id, status: 'removed' });
  assert.equal(arePeers(ctx.store, group.a.id, group.b.id), false);
  const message = await call(ctx, group.a, `/api/messages/${group.b.id}`, {
    method: 'POST', body: { body: 'After removal' }
  });
  assert.equal(message.status, 403);

  addMember(ctx, group.classId, group.b.id);
  assert.equal(arePeers(ctx.store, group.a.id, group.b.id), true);
  // A block seeded by an import or another module may use a different id.
  ctx.store.put('blocks', {
    id: 'legacy-block', fromId: group.b.id, toId: group.a.id, createdAt: new Date().toISOString()
  });
  assert.equal(arePeers(ctx.store, group.a.id, group.b.id), false);
  const blockedMessage = await call(ctx, group.a, `/api/messages/${group.b.id}`, {
    method: 'POST', body: { body: 'After a seeded block' }
  });
  assert.equal(blockedMessage.status, 403);
  const unblocked = await call(ctx, group.b, `/api/blocks/${group.a.id}`, { method: 'DELETE' });
  assert.equal(unblocked.status, 200);
  assert.equal(arePeers(ctx.store, group.a.id, group.b.id), false,
    'unblocking a seeded block does not restore the old connection');
});

// ---------------------------------------------------------------- persistence

test('connections, messages, reports and blocks persist in SQLite across reopen', async (t) => {
  const dbPath = tempDb();
  let ctx = await startApp(t, { dbPath });
  const group = await makePeers(ctx);
  const sent = await call(ctx, group.a, `/api/messages/${group.b.id}`, {
    method: 'POST', body: { body: 'Persist me.' }
  });
  assert.equal(sent.status, 200);
  await call(ctx, group.a, '/api/reports', {
    method: 'POST', body: { kind: 'message', sourceId: sent.json.item.id, reason: 'other' }
  });
  await new Promise((resolve) => ctx.app.server.close(resolve));
  ctx.store.close();

  const reopened = await startApp(t, { dbPath });
  assert.equal(reopened.store.list('connections').length, 1);
  assert.equal(reopened.store.list('messages').length, 1);
  assert.equal(reopened.store.list('reports').length, 1);

  const login = await rawRequest(reopened.base, '/api/auth/login', {
    method: 'POST', body: { username: group.a.username, password: 'correct horse 9' }
  });
  assert.equal(login.status, 200);
  const session = { cookie: cookieFrom(login), csrf: login.json.csrfToken };
  const thread = await call(reopened, session, `/api/messages/${group.b.id}`);
  assert.equal(thread.status, 200);
  assert.deepEqual(thread.json.items.map((item) => item.body), ['Persist me.']);
});
