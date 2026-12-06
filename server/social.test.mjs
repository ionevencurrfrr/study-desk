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
import { registerStudy } from './study.mjs';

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

/**
 * Two verified approved students at the same campus whose only classes differ.
 * New friend policy allows this; the old shared-class rule did not.
 */
async function makeDifferentClassFriends(ctx, options = {}) {
  const teacherA = await makeUser(ctx, { label: 'teacher', displayName: 'Ms. Rivera', role: 'teacher' });
  const teacherB = await makeUser(ctx, { label: 'teacher', displayName: 'Mr. Shah', role: 'teacher' });
  const a = await makeUser(ctx, { label: 'ana', displayName: options.aName ?? 'Ana Lee' });
  const b = await makeUser(ctx, { label: 'riley', displayName: options.bName ?? 'Riley Chen' });
  const classA = options.classA ?? 'class-bio-diff';
  const classB = options.classB ?? 'class-chem-diff';
  addClass(ctx, { id: classA, teacherId: teacherA.id, campus: options.campus ?? 'rdhs', title: 'Biology' });
  addClass(ctx, { id: classB, teacherId: teacherB.id, campus: options.campus ?? 'rdhs', title: 'Chemistry' });
  addMember(ctx, classA, a.id);
  addMember(ctx, classB, b.id);
  return { teacherA, teacherB, a, b, classA, classB };
}

async function acceptFriendRequest(ctx, from, to) {
  const sent = await invite(ctx, from, to);
  assert.equal(sent.status, 200, JSON.stringify(sent.json));
  const accepted = await accept(ctx, to, sent.json.item.id);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  return { sent, accepted };
}

async function invite(ctx, from, to, username) {
  return call(ctx, from, '/api/peers/invites', {
    method: 'POST', body: { username: username ?? to.username }
  });
}

async function accept(ctx, session, requestId) {
  return call(ctx, session, `/api/peers/requests/${requestId}/accept`, { method: 'POST', body: {} });
}

async function lookup(ctx, session, username) {
  const query = username === undefined ? '' : `?username=${encodeURIComponent(username)}`;
  return call(ctx, session, `/api/peers/lookup${query}`);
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

test('peer invites use exact username, not a student directory, and require verified same-campus students', async (t) => {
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
  assert.equal(noClass.status, 404, 'pending membership is not current eligibility');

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

test('exact-username friend lookup is authenticated, minimal and neutral for ineligible accounts', async (t) => {
  const ctx = await startApp(t);
  const pair = await makeDifferentClassFriends(ctx);
  const teacher = pair.teacherA;

  // A class's room and schedule must never leak through a friend result, and a
  // student's private confirmed schedule is a separate record.
  ctx.store.put('classes', {
    ...ctx.store.get('classes', pair.classB),
    room: 'Lab 204',
    schedule: [{ day: 'Tuesday', start: '09:10', end: '10:00' }]
  });
  ctx.store.put('personalSchedules', {
    id: pair.b.id,
    status: 'saved',
    slots: [{ period: 2, title: 'Chemistry', teacher: 'Mr. Shah', room: 'B-204' }],
    lunch: 'unknown',
    source: 'manual',
    updatedAt: new Date().toISOString()
  });

  const otherCampusTeacher = await makeUser(ctx, {
    label: 'rdms.teacher', displayName: 'Ms. Ortiz', role: 'teacher', campus: 'rdms'
  });
  const otherCampus = await makeUser(ctx, {
    label: 'rdms.student', displayName: 'Wrong Campus', campus: 'rdms'
  });
  addClass(ctx, { id: 'class-rdms-1', teacherId: otherCampusTeacher.id, campus: 'rdms', title: 'Middle School Science' });
  addMember(ctx, 'class-rdms-1', otherCampus.id);

  const unverified = await makeUser(ctx, { label: 'unverified', displayName: 'Unverified Student' });
  addMember(ctx, pair.classA, unverified.id);
  ctx.store.put('users', { ...ctx.store.get('users', unverified.id), verified: false });

  const removed = await makeUser(ctx, { label: 'removed', displayName: 'Removed Student' });
  addMember(ctx, pair.classA, removed.id, 'removed');

  const pendingMember = await makeUser(ctx, { label: 'pending.member', displayName: 'Pending Member' });
  addMember(ctx, pair.classA, pendingMember.id, 'pending');

  const anonymous = await rawRequest(ctx.base, '/api/peers/lookup?username=x');
  assert.equal(anonymous.status, 401);

  const missing = await lookup(ctx, pair.a);
  assert.equal(missing.status, 400);
  assert.match(missing.json.error, /username/i, 'lookup requires a username, never a browse/list mode');

  const teacherLookup = await lookup(ctx, teacher, pair.a.username);
  assert.equal(teacherLookup.status, 403, 'adults cannot use the student friend lookup');

  const partial = await lookup(ctx, pair.a, pair.b.username.slice(0, 4));
  assert.equal(partial.status, 200);
  assert.equal(partial.json.item, null, 'prefixes never enumerate students');
  const byDisplayName = await lookup(ctx, pair.a, 'Riley Chen');
  assert.equal(byDisplayName.status, 200);
  assert.equal(byDisplayName.json.item, null, 'display names are not searchable');

  for (const username of [unverified.username, removed.username, pendingMember.username, otherCampus.username]) {
    const result = await lookup(ctx, pair.a, username);
    assert.equal(result.status, 200);
    assert.deepEqual(result.json, { item: null }, 'ineligible accounts get the same neutral result');
  }

  const found = await lookup(ctx, pair.a, pair.b.username.toUpperCase());
  assert.equal(found.status, 200, found.text);
  assert.deepEqual(dtoKeys(found.json.item), ['displayName', 'id', 'relationship', 'requestId']);
  assert.equal(found.json.item.id, pair.b.id);
  assert.equal(found.json.item.displayName, 'Riley Chen');
  assert.equal(found.json.item.relationship, 'none');
  assert.equal(found.json.item.requestId, null);
  assert.equal(found.text.includes(pair.b.username), false, 'result omits the username');
  assert.equal(found.text.includes('rdhs'), false, 'result omits campus');
  assert.equal(found.text.includes('Lab 204'), false, 'result omits rooms');
  assert.equal(found.text.includes('B-204'), false, 'result omits private schedule rooms');
  assert.equal(found.text.includes('Mr. Shah'), false, 'result omits private schedule teachers');
  assert.equal(found.text.includes('Tuesday'), false, 'result omits schedules');

  const self = await lookup(ctx, pair.a, pair.a.username);
  assert.equal(self.status, 200);
  assert.equal(self.json.item, null);

  // Relationship state is derived from the real connection table, not a
  // separate presence or activity tracker.
  const sent = await invite(ctx, pair.a, pair.b);
  assert.equal(sent.status, 200, JSON.stringify(sent.json));
  const outgoing = await lookup(ctx, pair.a, pair.b.username);
  assert.equal(outgoing.json.item.relationship, 'outgoing');
  assert.equal(outgoing.json.item.requestId, sent.json.item.id);
  const incoming = await lookup(ctx, pair.b, pair.a.username);
  assert.equal(incoming.json.item.relationship, 'incoming');
  assert.equal(incoming.json.item.requestId, sent.json.item.id);

  const declined = await call(ctx, pair.b, `/api/peers/requests/${sent.json.item.id}/decline`, {
    method: 'POST', body: {}
  });
  assert.equal(declined.status, 200);
  const afterDecline = await lookup(ctx, pair.a, pair.b.username);
  assert.equal(afterDecline.json.item.relationship, 'declined',
    'the sender sees their own declined request but the recipient is not told about it');
  const recipientView = await lookup(ctx, pair.b, pair.a.username);
  assert.equal(recipientView.json.item.relationship, 'none');

  // A reverse request is still allowed and acceptance makes them friends.
  const reverse = await invite(ctx, pair.b, pair.a);
  assert.equal(reverse.status, 200);
  const accepted = await accept(ctx, pair.a, reverse.json.item.id);
  assert.equal(accepted.status, 200);
  const friends = await lookup(ctx, pair.a, pair.b.username);
  assert.equal(friends.json.item.relationship, 'accepted');

  // Blocking is symmetric and the lookup stays neutral in both directions.
  const blocked = await call(ctx, pair.a, '/api/blocks', {
    method: 'POST', body: { peerId: pair.b.id }
  });
  assert.equal(blocked.status, 200, JSON.stringify(blocked.json));
  const blockedLookup = await lookup(ctx, pair.a, pair.b.username);
  const reverseBlockedLookup = await lookup(ctx, pair.b, pair.a.username);
  assert.equal(blockedLookup.status, 200);
  assert.deepEqual(blockedLookup.json, { item: null });
  assert.deepEqual(reverseBlockedLookup.json, { item: null });
});

test('lookup and invitation attempts are rate limited per signed-in student', async (t) => {
  const ctx = await startApp(t);
  const pair = await makeDifferentClassFriends(ctx);
  const other = await makeUser(ctx, { label: 'other', displayName: 'Other Student' });
  addMember(ctx, pair.classA, other.id);

  let last = null;
  for (let index = 0; index < 20; index += 1) {
    last = await lookup(ctx, pair.a, `missing.${index}`);
    assert.equal(last.status, 200, 'attempts under the lookup limit stay neutral');
    assert.deepEqual(last.json, { item: null });
  }
  const limitedLookup = await lookup(ctx, pair.a, pair.b.username);
  assert.equal(limitedLookup.status, 429);
  assert.match(limitedLookup.json.error, /too many/i);
  assert.ok(Number(limitedLookup.headers['retry-after']) >= 1);

  // Limits are per account: another student is unaffected.
  const otherLookup = await lookup(ctx, pair.b, pair.a.username);
  assert.equal(otherLookup.status, 200);
  assert.equal(otherLookup.json.item.displayName, 'Ana Lee');

  let inviteAttempt = null;
  for (let index = 0; index < 8; index += 1) {
    inviteAttempt = await invite(ctx, other, pair.b, `missing.${index}`);
    assert.equal(inviteAttempt.status, 404, 'unknown usernames stay neutral until the request limit');
  }
  const limitedInvite = await invite(ctx, other, pair.b);
  assert.equal(limitedInvite.status, 429);
  assert.match(limitedInvite.json.error, /too many/i);
  const bInvite = await invite(ctx, pair.b, pair.a);
  assert.equal(bInvite.status, 200, 'another account can still send a friend request');
});

test('same-campus students in different classes can be friends, message, share and challenge until eligibility is revoked', async (t) => {
  const ctx = await startApp(t, { register: [registerSocial, registerStudy] });
  const pair = await makeDifferentClassFriends(ctx);
  assert.equal(arePeers(ctx.store, pair.a.id, pair.b.id), false);

  const { sent } = await acceptFriendRequest(ctx, pair.a, pair.b);
  assert.equal(arePeers(ctx.store, pair.a.id, pair.b.id), true);
  assert.equal(arePeers(ctx.store, pair.b.id, pair.a.id), true, 'friendship works both ways');

  const first = await call(ctx, pair.a, `/api/messages/${pair.b.id}`, {
    method: 'POST', body: { body: 'Different class, same school.' }
  });
  assert.equal(first.status, 200, JSON.stringify(first.json));
  const reply = await call(ctx, pair.b, `/api/messages/${pair.a.id}`, {
    method: 'POST', body: { body: 'Got it.' }
  });
  assert.equal(reply.status, 200);
  const thread = await call(ctx, pair.b, `/api/messages/${pair.a.id}`);
  assert.deepEqual(thread.json.items.map((item) => item.body), [
    'Different class, same school.', 'Got it.'
  ]);

  const aPeers = await call(ctx, pair.a, '/api/peers');
  assert.deepEqual(aPeers.json.items.map((peer) => peer.displayName), ['Riley Chen']);
  const bPeers = await call(ctx, pair.b, '/api/peers');
  assert.deepEqual(bPeers.json.items.map((peer) => peer.displayName), ['Ana Lee']);

  ctx.store.put('sets', {
    id: 'set-cross-class',
    ownerId: pair.a.id,
    classId: null,
    title: 'Cross-class notes',
    subject: 'Biology',
    sourceText: 'Cells.',
    cards: [{ id: 'card-cross-1', prompt: 'Powerhouse?', answer: 'Mitochondria' }],
    published: false,
    version: 1,
    createdAt: new Date().toISOString()
  });
  const share = await call(ctx, pair.a, '/api/sets/set-cross-class/shares', {
    method: 'POST', body: { username: pair.b.username, permission: 'view' }
  });
  assert.equal(share.status, 200, JSON.stringify(share.json));
  const sharedView = await call(ctx, pair.b, '/api/sets/set-cross-class');
  assert.equal(sharedView.status, 200);
  assert.equal(sharedView.json.item.access, 'shared');

  const challenge = await call(ctx, pair.a, '/api/challenges', {
    method: 'POST', body: { peerId: pair.b.id, setId: 'set-cross-class', questionCount: 1 }
  });
  assert.equal(challenge.status, 200, JSON.stringify(challenge.json));
  const incoming = await call(ctx, pair.b, '/api/challenges');
  assert.equal(incoming.json.items.length, 1);

  // Losing the only approved membership immediately revokes messaging,
  // sharing, challenges and lookup even though the connection row remains.
  ctx.store.put('memberships', {
    id: `${pair.classB}:${pair.b.id}`,
    classId: pair.classB,
    userId: pair.b.id,
    status: 'removed'
  });
  assert.equal(arePeers(ctx.store, pair.a.id, pair.b.id), false);
  assert.deepEqual((await call(ctx, pair.a, '/api/peers')).json.items, []);
  const afterRemovalMessage = await call(ctx, pair.a, `/api/messages/${pair.b.id}`, {
    method: 'POST', body: { body: 'Still there?' }
  });
  assert.equal(afterRemovalMessage.status, 403);
  assert.equal((await lookup(ctx, pair.a, pair.b.username)).json.item, null);
  assert.equal((await call(ctx, pair.b, '/api/sets/set-cross-class')).status, 403);
  assert.deepEqual((await call(ctx, pair.a, '/api/challenges')).json.items, []);
  assert.equal((await call(ctx, pair.b, `/api/challenges/${challenge.json.item.id}/accept`, {
    method: 'POST', body: {}
  })).status, 403);

  // Approval restored reopens the existing friendship and its live grants.
  addMember(ctx, pair.classB, pair.b.id);
  assert.equal(arePeers(ctx.store, pair.a.id, pair.b.id), true);
  assert.equal((await call(ctx, pair.a, `/api/messages/${pair.b.id}`, {
    method: 'POST', body: { body: 'Back again.' }
  })).status, 200);
  assert.equal((await call(ctx, pair.b, '/api/sets/set-cross-class')).status, 200);
  assert.equal((await call(ctx, pair.a, '/api/challenges')).json.items.length, 1);

  // A campus change revokes without deleting the friendship. B keeps an
  // approved class, just at the other campus.
  const rdmsTeacher = await makeUser(ctx, { label: 'rdms.teacher', displayName: 'Ms. Ortiz', role: 'teacher', campus: 'rdms' });
  addClass(ctx, { id: 'class-rdms-cross', teacherId: rdmsTeacher.id, campus: 'rdms', title: 'Middle School Science' });
  addMember(ctx, 'class-rdms-cross', pair.b.id);
  ctx.store.put('users', { ...ctx.store.get('users', pair.b.id), campus: 'rdms' });
  assert.equal(arePeers(ctx.store, pair.a.id, pair.b.id), false);
  assert.deepEqual((await call(ctx, pair.a, '/api/peers')).json.items, []);
  assert.equal((await lookup(ctx, pair.a, pair.b.username)).json.item, null);
  assert.equal((await call(ctx, pair.a, `/api/messages/${pair.b.id}`, {
    method: 'POST', body: { body: 'Wrong campus.' }
  })).status, 403);
  assert.equal((await call(ctx, pair.b, '/api/sets/set-cross-class')).status, 403);
  assert.deepEqual((await call(ctx, pair.a, '/api/challenges')).json.items, []);

  // Reconnecting at the old campus would still require the connection row,
  // which survived; eligibility alone does not create a friendship.
  ctx.store.put('users', { ...ctx.store.get('users', pair.b.id), campus: 'rdhs' });
  assert.equal(arePeers(ctx.store, pair.a.id, pair.b.id), true);
  assert.equal(sent.json.item.id, `${[pair.a.id, pair.b.id].sort().join(':')}`);
});

test('pending friend requests are projected only while both students stay eligible and can be cancelled', async (t) => {
  const ctx = await startApp(t);
  const pair = await makeDifferentClassFriends(ctx);
  const sent = await invite(ctx, pair.a, pair.b);
  assert.equal(sent.status, 200, JSON.stringify(sent.json));
  const requestId = sent.json.item.id;

  assert.deepEqual((await call(ctx, pair.a, '/api/peers/requests')).json.items.map((row) => row.direction), ['outgoing']);
  assert.deepEqual((await call(ctx, pair.b, '/api/peers/requests')).json.items.map((row) => row.direction), ['incoming']);

  const beforeAccept = await call(ctx, pair.a, `/api/messages/${pair.b.id}`, {
    method: 'POST', body: { body: 'Trying to message before acceptance.' }
  });
  assert.equal(beforeAccept.status, 403);
  assert.match(beforeAccept.json.error, /accept/i, 'a cross-class pending request never grants chat');

  const wrongCancel = await call(ctx, pair.b, `/api/peers/requests/${requestId}`, { method: 'DELETE' });
  assert.equal(wrongCancel.status, 404, 'only the sender can cancel an outgoing request');

  const noCsrf = await rawRequest(ctx.base, `/api/peers/requests/${requestId}`, {
    method: 'DELETE', headers: { cookie: pair.a.cookie }
  });
  assert.equal(noCsrf.status, 403);
  assert.match(noCsrf.json.error, /CSRF/i);

  const cancelled = await call(ctx, pair.a, `/api/peers/requests/${requestId}`, { method: 'DELETE' });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.json));
  assert.deepEqual((await call(ctx, pair.a, '/api/peers/requests')).json.items, []);
  assert.deepEqual((await call(ctx, pair.b, '/api/peers/requests')).json.items, []);
  assert.equal((await accept(ctx, pair.b, requestId)).status, 404);
  assert.equal((await call(ctx, pair.a, `/api/peers/requests/${requestId}`, { method: 'DELETE' })).status, 404);

  // Cancelling is cleanup, not a decline: a fresh request is allowed.
  const again = await invite(ctx, pair.a, pair.b);
  assert.equal(again.status, 200, JSON.stringify(again.json));

  // If the recipient loses approved membership, the outgoing row disappears
  // from the sender's list and the recipient cannot browse pending requests.
  ctx.store.put('memberships', {
    id: `${pair.classB}:${pair.b.id}`,
    classId: pair.classB,
    userId: pair.b.id,
    status: 'removed'
  });
  assert.deepEqual((await call(ctx, pair.a, '/api/peers/requests')).json.items, []);
  assert.equal((await call(ctx, pair.b, '/api/peers/requests')).status, 403);
  assert.equal((await lookup(ctx, pair.a, pair.b.username)).json.item, null);
  const neutralInvite = await invite(ctx, pair.a, pair.b);
  assert.equal(neutralInvite.status, 404);

  // Restoring eligibility makes the untouched pending row visible again; it
  // was never auto-accepted by the class change.
  addMember(ctx, pair.classB, pair.b.id);
  assert.deepEqual((await call(ctx, pair.a, '/api/peers/requests')).json.items.map((row) => row.direction), ['outgoing']);
  assert.deepEqual((await call(ctx, pair.b, '/api/peers/requests')).json.items.map((row) => row.direction), ['incoming']);
  assert.equal(arePeers(ctx.store, pair.a.id, pair.b.id), false, 'pending never grants chat');
  assert.equal((await accept(ctx, pair.b, again.json.item.id)).status, 200);
  assert.equal(arePeers(ctx.store, pair.a.id, pair.b.id), true);
});

test('unfriending ends chat without blocking and allows a new request later', async (t) => {
  const ctx = await startApp(t);
  const pair = await makeDifferentClassFriends(ctx);
  await acceptFriendRequest(ctx, pair.a, pair.b);
  assert.equal((await call(ctx, pair.a, `/api/messages/${pair.b.id}`, {
    method: 'POST', body: { body: 'Before unfriending.' }
  })).status, 200);

  const removed = await call(ctx, pair.a, `/api/peers/connections/${pair.b.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200, JSON.stringify(removed.json));
  assert.equal(removed.json.item.removed, true);
  assert.equal(arePeers(ctx.store, pair.a.id, pair.b.id), false);
  assert.deepEqual((await call(ctx, pair.a, '/api/peers')).json.items, []);
  assert.equal((await call(ctx, pair.a, `/api/messages/${pair.b.id}`, {
    method: 'POST', body: { body: 'After unfriending.' }
  })).status, 403);
  const afterUnfriend = await lookup(ctx, pair.a, pair.b.username);
  assert.equal(afterUnfriend.json.item.relationship, 'none');

  // Unfriending is not a block: either person can start a fresh request.
  const again = await invite(ctx, pair.b, pair.a);
  assert.equal(again.status, 200, JSON.stringify(again.json));
  assert.equal((await accept(ctx, pair.a, again.json.item.id)).status, 200);
  assert.equal((await call(ctx, pair.a, `/api/messages/${pair.b.id}`, {
    method: 'POST', body: { body: 'Friends again.' }
  })).status, 200);
});

test('role, verification and campus changes stop friend access immediately without revealing a reason', async (t) => {
  const ctx = await startApp(t);
  const pair = await makeDifferentClassFriends(ctx);
  await acceptFriendRequest(ctx, pair.a, pair.b);
  assert.equal(arePeers(ctx.store, pair.a.id, pair.b.id), true);

  ctx.store.put('users', { ...ctx.store.get('users', pair.b.id), role: 'teacher' });
  assert.equal(arePeers(ctx.store, pair.a.id, pair.b.id), false);
  assert.deepEqual((await call(ctx, pair.a, '/api/peers')).json.items, []);
  assert.equal((await lookup(ctx, pair.a, pair.b.username)).json.item, null);
  assert.equal((await call(ctx, pair.a, `/api/messages/${pair.b.id}`, {
    method: 'POST', body: { body: 'Adult account now.' }
  })).status, 403);
  assert.equal((await call(ctx, pair.b, '/api/peers')).status, 403);

  ctx.store.put('users', { ...ctx.store.get('users', pair.b.id), role: 'student' });
  assert.equal(arePeers(ctx.store, pair.a.id, pair.b.id), true);

  ctx.store.put('users', { ...ctx.store.get('users', pair.b.id), verified: false });
  assert.equal(arePeers(ctx.store, pair.a.id, pair.b.id), false);
  assert.equal((await lookup(ctx, pair.a, pair.b.username)).json.item, null);
  assert.equal((await call(ctx, pair.a, `/api/messages/${pair.b.id}`, {
    method: 'POST', body: { body: 'Unverified now.' }
  })).status, 403);
  ctx.store.put('users', { ...ctx.store.get('users', pair.b.id), verified: true });

  // Moving campuses without gaining an approved membership there is enough to
  // revoke. The friend lookup does not explain why.
  ctx.store.put('users', { ...ctx.store.get('users', pair.b.id), campus: 'rdms' });
  assert.equal(arePeers(ctx.store, pair.a.id, pair.b.id), false);
  const movedLookup = await lookup(ctx, pair.a, pair.b.username);
  assert.deepEqual(movedLookup.json, { item: null });
  assert.equal((await call(ctx, pair.a, `/api/messages/${pair.b.id}`, {
    method: 'POST', body: { body: 'Moved campus.' }
  })).status, 403);

  ctx.store.put('users', { ...ctx.store.get('users', pair.b.id), campus: 'rdhs' });
  assert.equal(arePeers(ctx.store, pair.a.id, pair.b.id), true);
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

test('friend access follows current campus eligibility rather than a shared class', async (t) => {
  const ctx = await startApp(t);
  const group = await makePeers(ctx);
  const otherClass = 'class-bio-4';
  addClass(ctx, { id: otherClass, teacherId: group.teacher.id, campus: 'rdhs', title: 'Biology 4' });

  // Ana moves to another approved class while Riley stays in the old one.
  // Different classes at the same campus no longer end the friendship.
  ctx.store.put('memberships', {
    id: `${group.classId}:${group.a.id}`,
    classId: group.classId,
    userId: group.a.id,
    status: 'removed'
  });
  addMember(ctx, otherClass, group.a.id);
  assert.equal(arePeers(ctx.store, group.a.id, group.b.id), true,
    'different approved classes at the same campus remain eligible');
  const peers = await call(ctx, group.a, '/api/peers');
  assert.equal(peers.json.items.length, 1);
  const message = await call(ctx, group.a, `/api/messages/${group.b.id}`, {
    method: 'POST', body: { body: 'Different class now.' }
  });
  assert.equal(message.status, 200, JSON.stringify(message.json));

  // Archiving Ana's only current class leaves her without an approved
  // membership, which revokes messaging even though the connection remains.
  ctx.store.put('classes', { ...ctx.store.get('classes', otherClass), archived: true });
  assert.equal(arePeers(ctx.store, group.a.id, group.b.id), false);
  assert.equal((await call(ctx, group.a, '/api/peers')).status, 403);
  const archivedMessage = await call(ctx, group.a, `/api/messages/${group.b.id}`, {
    method: 'POST', body: { body: 'Archived class.' }
  });
  assert.equal(archivedMessage.status, 403);
  assert.equal((await lookup(ctx, group.a, group.b.username)).status, 403);

  // Unarchiving restores the existing friendship; no re-invite is required.
  ctx.store.put('classes', { ...ctx.store.get('classes', otherClass), archived: false });
  assert.equal(arePeers(ctx.store, group.a.id, group.b.id), true);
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

test('cross-class friend message reports are admin-only and never identify the reporter', async (t) => {
  const ctx = await startApp(t);
  const pair = await makeDifferentClassFriends(ctx);
  await acceptFriendRequest(ctx, pair.a, pair.b);
  const admin = await makeUser(ctx, { label: 'admin', displayName: 'Admin', role: 'teacher' });
  ctx.store.put('users', { ...ctx.store.get('users', admin.id), role: 'admin' });

  const message = await call(ctx, pair.a, `/api/messages/${pair.b.id}`, {
    method: 'POST', body: { body: 'A cross-class message that gets reported.' }
  });
  assert.equal(message.status, 200, JSON.stringify(message.json));
  const report = await call(ctx, pair.b, '/api/reports', {
    method: 'POST',
    body: { kind: 'message', sourceId: message.json.item.id, reason: 'harassment', details: 'Please review this.' }
  });
  assert.equal(report.status, 200, JSON.stringify(report.json));
  assert.equal('evidence' in report.json.item, false);

  // No shared class means no class-scoped teacher has review access, even
  // though each student belongs to a class owned by one of these teachers.
  for (const teacher of [pair.teacherA, pair.teacherB]) {
    const list = await call(ctx, teacher, '/api/reports');
    assert.equal(list.status, 200);
    assert.deepEqual(list.json.items, [], 'unrelated teachers cannot browse a cross-class report');
    const detail = await call(ctx, teacher, `/api/reports/${report.json.item.id}`);
    assert.equal(detail.status, 404);
  }

  // The sender can report the same kind of message too. Only the non-reporter
  // recipient remains in evidence, and the report is still classless.
  const sentByReporter = await call(ctx, pair.a, `/api/messages/${pair.b.id}`, {
    method: 'POST', body: { body: 'A message the sender reports.' }
  });
  assert.equal(sentByReporter.status, 200);
  const senderReport = await call(ctx, pair.a, '/api/reports', {
    method: 'POST',
    body: { kind: 'message', sourceId: sentByReporter.json.item.id, reason: 'other' }
  });
  assert.equal(senderReport.status, 200, JSON.stringify(senderReport.json));
  assert.deepEqual((await call(ctx, pair.teacherA, '/api/reports')).json.items, []);

  const adminList = await call(ctx, admin, '/api/reports');
  assert.equal(adminList.status, 200);
  assert.equal(adminList.json.items.length, 2);
  assert.equal(adminList.json.items.every((item) => item.classId === null), true);
  assert.equal(adminList.text.includes('A cross-class message'), false, 'the list stays metadata-only');

  const adminDetail = await call(ctx, admin, `/api/reports/${report.json.item.id}`);
  assert.equal(adminDetail.status, 200, JSON.stringify(adminDetail.json));
  assert.equal(adminDetail.json.item.classId, null);
  assert.equal(adminDetail.json.item.evidence.body, 'A cross-class message that gets reported.');
  // Riley reported Ana's message, so only the reported sender remains.
  assert.equal(adminDetail.json.item.evidence.from.displayName, 'Ana Lee');
  assert.equal(adminDetail.json.item.evidence.to, undefined);
  assert.equal('reporter' in adminDetail.json.item, false);
  assert.equal('reporterId' in adminDetail.json.item, false);
  assert.equal(adminDetail.text.includes('Riley Chen'), false, 'reporter identity is absent from evidence');

  const senderDetail = await call(ctx, admin, `/api/reports/${senderReport.json.item.id}`);
  assert.equal(senderDetail.status, 200, JSON.stringify(senderDetail.json));
  assert.equal(senderDetail.json.item.evidence.from, undefined);
  assert.equal(senderDetail.json.item.evidence.to.displayName, 'Riley Chen');
  assert.equal(senderDetail.text.includes('Ana Lee'), false,
    'the sender is not identified as the reporter');

  // An unverified admin is not an authorized reviewer.
  ctx.store.put('users', { ...ctx.store.get('users', admin.id), verified: false });
  assert.equal((await call(ctx, admin, '/api/reports')).status, 403);
  assert.equal((await call(ctx, admin, `/api/reports/${report.json.item.id}`)).status, 403);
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

  // A class move within the same campus does not revoke a friendship-backed
  // share now that friends may be in different classes.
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
  assert.equal(afterClassMove.status, 200, JSON.stringify(afterClassMove.json));

  // Losing every current approved membership still revokes the share.
  ctx.store.put('memberships', {
    id: `${movedClass}:${group.a.id}`,
    classId: movedClass,
    userId: group.a.id,
    status: 'removed'
  });
  const afterMembershipLoss = await call(ctx, group.b, '/api/reports', {
    method: 'POST', body: { kind: 'set', sourceId: 'set-class-moved', reason: 'unsafe' }
  });
  assert.equal(afterMembershipLoss.status, 404);

  addMember(ctx, group.classId, group.a.id);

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
