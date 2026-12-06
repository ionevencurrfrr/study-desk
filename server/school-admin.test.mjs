import test from 'node:test';
import assert from 'node:assert/strict';
import { startCommunity, account } from './test-harness.mjs';

async function friends(ctx) {
  const teacher = await account(ctx, 'adm.teacher', 'teacher');
  const a = await account(ctx, 'adm.alex', 'student');
  const b = await account(ctx, 'adm.bea', 'student');
  const room = (await teacher.send('POST', '/api/classes', { title: 'Bio', subject: 'Science', period: 'P1', term: 'T1' })).json.item;
  for (const s of [a, b]) {
    await s.send('POST', '/api/classes/join', { code: room.code });
    await teacher.send('PATCH', `/api/classes/${room.id}/memberships/${s.user.id}`, { status: 'approved' });
  }
  const inv = (await a.send('POST', '/api/peers/invites', { username: 'adm.bea' })).json.item;
  await b.send('POST', `/api/peers/requests/${inv.id}/accept`, {});
  const set = (await a.send('POST', '/api/sets', { title: 'Words', subject: 'Lang', cards: [{ prompt: 'a', answer: 'b' }, { prompt: 'c', answer: 'd' }] })).json.item;
  return { teacher, a, b, set };
}

test('admin policy switches are enforced by the real messaging, challenge and sharing routes and recorded in history', async (t) => {
  const ctx = await startCommunity(t);
  const admin = await account(ctx, 'adm.admin', 'admin');
  const { a, b, set } = await friends(ctx);
  assert.equal((await a.send('POST', `/api/messages/${b.user.id}`, { body: 'hi' })).status, 200);

  const off = await admin.send('PUT', '/api/admin/policies', { peerMessaging: false, headToHead: false, setSharing: false, reason: 'Pilot week' });
  assert.equal(off.status, 200, off.text);
  assert.equal(off.json.changes.length, 3);
  assert.deepEqual((await a.get('/api/policies')).json.item, { peerMessaging: false, headToHead: false, setSharing: false });

  const msg = await a.send('POST', `/api/messages/${b.user.id}`, { body: 'hi again' });
  assert.equal(msg.status, 403);
  assert.match(msg.json.error, /turned off/);
  assert.equal((await a.send('POST', '/api/challenges', { setId: set.id, opponentId: b.user.id })).status, 403);
  assert.equal((await a.send('POST', `/api/sets/${set.id}/shares`, { userId: b.user.id, permission: 'view' })).status, 403);

  assert.equal((await admin.send('PUT', '/api/admin/policies', { peerMessaging: false })).status, 409, 'no-op changes are refused');
  await admin.send('PUT', '/api/admin/policies', { peerMessaging: true });
  assert.equal((await a.send('POST', `/api/messages/${b.user.id}`, { body: 'back on' })).status, 200);

  const history = await admin.get('/api/admin/history');
  assert.equal(history.status, 200);
  const changes = history.json.items.filter((e) => e.action === 'policy_change');
  assert.equal(changes.length, 2);
  assert.equal(changes[1].detail.reason, 'Pilot week');
  assert.ok(history.json.items.every((e) => !('ip' in e)), 'history never exposes IPs');
});

test('only verified admins manage policies, announcements and history', async (t) => {
  const ctx = await startCommunity(t);
  const pendingAdmin = await account(ctx, 'adm.pending', 'admin', { verified: false });
  const teacher = await account(ctx, 'adm.t2', 'teacher');
  for (const who of [pendingAdmin, teacher]) {
    assert.equal((await who.send('PUT', '/api/admin/policies', { headToHead: false })).status, 403);
    assert.equal((await who.send('POST', '/api/admin/announcements', { title: 'x', body: 'y' })).status, 403);
    assert.equal((await who.get('/api/admin/history')).status, 403);
    assert.equal((await who.get('/api/admin/policies')).status, 403);
  }
  assert.equal((await teacher.send('PUT', '/api/admin/policies', { bogus: true })).status, 403);
});

test('announcements reach only their audience and campus, can be removed, and are validated', async (t) => {
  const ctx = await startCommunity(t);
  const admin = await account(ctx, 'adm.a3', 'admin');
  const student = await account(ctx, 'adm.s3', 'student', { verified: false });
  const parent = await account(ctx, 'adm.p3', 'parent');
  const msStudent = await account(ctx, 'adm.ms3', 'student', { campus: 'rdms' });
  assert.equal((await admin.send('POST', '/api/admin/announcements', { title: '', body: 'y' })).status, 400);
  assert.equal((await admin.send('POST', '/api/admin/announcements', { title: 'x', body: 'y', audience: 'aliens' })).status, 400);
  const all = (await admin.send('POST', '/api/admin/announcements', { title: 'Snow day plan', body: 'Check here for updates.' })).json.item;
  await admin.send('POST', '/api/admin/announcements', { title: 'Parents night', body: 'Thursday.', audience: 'parents' });
  await admin.send('POST', '/api/admin/announcements', { title: 'HS only', body: 'Library hours.', audience: 'students', campus: 'rdhs' });
  const titles = async (who) => (await who.get('/api/announcements')).json.items.map((i) => i.title).sort();
  assert.deepEqual(await titles(student), ['HS only', 'Snow day plan']);
  assert.deepEqual(await titles(parent), ['Parents night', 'Snow day plan']);
  assert.deepEqual(await titles(msStudent), ['Snow day plan']);
  assert.equal((await admin.send('DELETE', `/api/admin/announcements/${all.id}`)).status, 200);
  assert.deepEqual(await titles(parent), ['Parents night']);
  const history = (await admin.get('/api/admin/history')).json.items.map((e) => e.action);
  assert.equal(history.filter((a) => a === 'announcement_publish').length, 3);
  assert.ok(history.includes('announcement_remove'));
});
