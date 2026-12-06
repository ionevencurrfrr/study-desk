// Backend Web Push: real HTTP, real SQLite, explicitly synthetic push transport.
// These tests prove application mechanics. They do not contact Apple, FCM,
// Mozilla, a phone, or any real push service.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createHash,
  createECDH,
  randomBytes
} from 'node:crypto';

import * as webpush from 'web-push';
import { createApp } from './core.mjs';
import { registerHomework, schoolDate, addDays } from './homework.mjs';
import { registerPush, startPushWorker } from './push.mjs';

const tempDirs = [];
function tempDb() {
  const dir = mkdtempSync(join(tmpdir(), 'study-desk-push-'));
  tempDirs.push(dir);
  return join(dir, 'community.sqlite');
}
process.on('exit', () => {
  for (const dir of tempDirs) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

// Seed and exercise the worker against today's America/New_York date. The
// explicit UTC conversion keeps the tests deterministic regardless of the
// host's timezone.
function newYorkAt(dateOnly, time = '07:00') {
  const [year, month, day] = dateOnly.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date(guess)).map((part) => [part.type, part.value]));
  const localAsUtc = Date.UTC(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour), Number(parts.minute)
  );
  return new Date(guess + (guess - localAsUtc));
}

const TODAY = schoolDate();
const TOMORROW = addDays(TODAY, 1);
const YESTERDAY = addDays(TODAY, -1);
const AT_0700 = newYorkAt(TODAY, '07:00');
const AT_0659 = new Date(AT_0700.getTime() - 60_000);
const AT_0720 = new Date(AT_0700.getTime() + 20 * 60_000);
const AT_0731 = new Date(AT_0700.getTime() + 31 * 60_000);
const AT_0900 = new Date(AT_0700.getTime() + 2 * 60 * 60_000);
const AT_1530 = newYorkAt(TODAY, '15:30');
const AT_2100 = newYorkAt(TODAY, '21:00');
const AT_2101 = newYorkAt(TODAY, '21:01');
const AT_NEXT_DAY = newYorkAt(TOMORROW, '07:00');

const VAPID = webpush.generateVAPIDKeys();
const VAPID_SUBJECT = 'mailto:operator@example.invalid';
const APPLE = 'https://web.push.apple.com/wpush/v2/test-apple-token';
const FCM = 'https://fcm.googleapis.com/fcm/send/test-fcm-token';
const MOZILLA = 'https://updates.push.services.mozilla.com/wpush/v2/test-mozilla-token';

const browserEcdh = createECDH('prime256v1');
browserEcdh.generateKeys();
const P256DH = browserEcdh.getPublicKey().toString('base64url');
const AUTH = randomBytes(16).toString('base64url');

function defaultPushOptions(overrides = {}) {
  return {
    publicKey: VAPID.publicKey,
    privateKey: VAPID.privateKey,
    subject: VAPID_SUBJECT,
    ...overrides
  };
}

function subscriptionBody(endpoint = APPLE, overrides = {}) {
  return {
    endpoint,
    expirationTime: null,
    keys: { p256dh: P256DH, auth: AUTH },
    ...overrides
  };
}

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

function sessionTokenFrom(cookie) {
  for (const part of String(cookie ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== 'sd_session') continue;
    const raw = part.slice(index + 1).trim();
    try { return decodeURIComponent(raw); } catch { return raw; }
  }
  return null;
}

function sessionIdFrom(cookie) {
  const token = sessionTokenFrom(cookie);
  assert.ok(token, 'test session cookie is present');
  return createHash('sha256').update(token).digest('hex');
}

async function startApp(t, options = {}) {
  const registrars = [registerHomework];
  if (options.push !== false) {
    if (options.useEnv) {
      registrars.push((router) => registerPush(router));
    } else {
      registrars.push((router) => registerPush(router, options.pushOptions ?? defaultPushOptions()));
    }
  }
  const app = createApp({ dbPath: options.dbPath ?? tempDb(), register: registrars });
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

async function register(ctx, {
  username,
  displayName = username,
  role = 'student',
  campus = 'rdhs',
  password = 'correct horse 9'
}) {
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
  const session = await register(ctx, { username: 'admin.push', displayName: 'Admin Push' });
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

function seedClass(ctx, {
  id = 'class-bio', teacherId, campus = 'rdhs', title = 'Biology 2', archived = false
} = {}) {
  ctx.app.store.put('classes', {
    id, teacherId, campus, title, subject: 'Biology', period: '2', term: '2026-27',
    code: 'BIO-2', codeEnabled: false, archived, schedule: [],
    createdAt: new Date().toISOString()
  });
  return id;
}

function joinClass(ctx, classId, userId, status = 'approved', timestamps = {}) {
  ctx.app.store.put('memberships', {
    id: `${classId}:${userId}`, classId, userId, status, ...timestamps
  });
}

function seedPersonalHomework(store, ownerId, {
  id = `personal-${randomBytes(4).toString('hex')}`,
  title = 'Private personal task',
  dueDate = TOMORROW,
  done = false,
  submitted = false
} = {}) {
  store.put('homework', {
    id,
    kind: 'personal',
    source: 'personal',
    ownerId,
    classId: null,
    title,
    subject: 'Private Subject',
    instructions: 'Private instructions that must never be pushed.',
    dueDate,
    dueTime: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });
  if (done || submitted) {
    store.put('homeworkStates', {
      id: `${id}:${ownerId}`,
      homeworkId: id,
      userId: ownerId,
      done,
      doneAt: done ? new Date().toISOString() : null,
      submissionText: submitted ? 'Private submission text.' : '',
      submittedAt: submitted ? new Date().toISOString() : null,
      submissionRevision: submitted ? 1 : 0,
      feedback: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
  }
  return id;
}

function seedClassHomework(ctx, teacherId, classId, {
  id = `classwork-${randomBytes(4).toString('hex')}`,
  title = 'Private class assignment',
  dueDate = TOMORROW,
  createdAt = new Date().toISOString()
} = {}) {
  ctx.app.store.put('homework', {
    id,
    kind: 'class',
    source: 'teacher',
    ownerId: teacherId,
    classId,
    title,
    subject: 'Private Class Subject',
    instructions: 'Private class instructions that must never be pushed.',
    dueDate,
    dueTime: null,
    createdAt,
    updatedAt: createdAt
  });
  return id;
}

function seedHomeworkState(store, homeworkId, userId, {
  done = false, submitted = false
} = {}) {
  store.put('homeworkStates', {
    id: `${homeworkId}:${userId}`,
    homeworkId,
    userId,
    done,
    doneAt: done ? new Date().toISOString() : null,
    submissionText: submitted ? 'Private received submission.' : '',
    submittedAt: submitted ? new Date().toISOString() : null,
    submissionRevision: submitted ? 1 : 0,
    feedback: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });
}

async function setPreferences(ctx, session, patch) {
  const response = await client(ctx, session)('PATCH', '/api/push/preferences', patch);
  assert.equal(response.status, 200, response.text);
  return response.json.item;
}

async function getAttention(ctx, session) {
  const response = await client(ctx, session)('GET', '/api/push/attention');
  assert.equal(response.status, 200, response.text);
  return response.json.item;
}

async function enroll(ctx, session, endpoint = APPLE) {
  const response = await client(ctx, session)('POST', '/api/push/subscriptions', subscriptionBody(endpoint));
  assert.equal(response.status, 200, response.text);
  assert.deepEqual(response.json, { ok: true });
  return response;
}

function seedSubscription(store, { userId, sessionId, endpoint = APPLE }) {
  const record = {
    id: `sub-${randomBytes(6).toString('hex')}`,
    endpoint,
    endpointHash: createHash('sha256').update(endpoint).digest('hex'),
    keys: { p256dh: P256DH, auth: AUTH },
    userId,
    sessionId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  store.put('pushSubscriptions', record);
  return record;
}

function startWorker(t, ctx, options = {}) {
  const at = options.at ?? AT_0700;
  const calls = [];
  const logs = [];
  const transport = options.transport ?? (async (subscription, payload, sendOptions) => {
    calls.push({ subscription, payload, options: sendOptions });
    return { statusCode: 201 };
  });
  const logger = options.logger ?? {
    warn: (...args) => logs.push(args.map(String).join(' ')),
    error: (...args) => logs.push(args.map(String).join(' '))
  };
  const stop = startPushWorker(ctx.app.store, {
    ...defaultPushOptions(),
    sendNotification: transport,
    now: () => new Date(at),
    intervalMs: 0,
    runOnStart: false,
    sendTimeoutMs: 200,
    logger,
    ...options
  });
  t.after(() => stop());
  return { stop, calls, logs, logger };
}

function payloadOf(call) {
  return JSON.parse(call.payload);
}

function extraNotice(at, overrides = {}) {
  return {
    id: 'notice-published-1',
    sessionId: 'session-private-1',
    classId: 'class-bio',
    kind: 'published',
    title: 'Private Biology extra help',
    text: 'Room 204 with Ms. Private Teacher. RSVP list attached.',
    createdAt: new Date(at.getTime() - 60_000).toISOString(),
    expiresAt: new Date(at.getTime() + 60 * 60_000).toISOString(),
    ...overrides
  };
}

async function setExtraHelpPreferences(ctx, session, patch = {}) {
  return setPreferences(ctx, session, {
    enabled: true,
    homework: false,
    study: false,
    overdue: false,
    extraHelp: true,
    time: '19:00',
    ...patch
  });
}

function privateSeedText(ctx) {
  const blob = JSON.stringify({
    homework: ctx.app.store.list('homework'),
    classes: ctx.app.store.list('classes'),
    users: ctx.app.store.list('users')
  });
  return blob;
}

// ------------------------------------------------------------------ config

test('push config is public, honest, and never exposes private VAPID material', async (t) => {
  const ctx = await startApp(t);
  const config = await ctx.request('/api/push/config');
  assert.equal(config.status, 200);
  assert.equal(config.json.configured, true);
  assert.equal(config.json.publicKey, VAPID.publicKey);
  assert.equal(typeof config.json.notice, 'string');
  assert.ok(config.json.notice.length > 20);
  assert.ok(!('privateKey' in config.json));
  assert.ok(!config.text.includes(VAPID.privateKey));

  assert.equal((await ctx.request('/api/push/preferences')).status, 401);
  assert.equal((await ctx.request('/api/push/attention')).status, 401);
  assert.equal((await ctx.request('/api/push/subscriptions', {
    method: 'POST', body: subscriptionBody()
  })).status, 401);
});

test('VAPID env is read only when options are not supplied', async (t) => {
  const saved = {
    publicKey: process.env.VAPID_PUBLIC_KEY,
    privateKey: process.env.VAPID_PRIVATE_KEY,
    subject: process.env.VAPID_SUBJECT
  };
  t.after(() => {
    for (const [name, value] of [
      ['VAPID_PUBLIC_KEY', saved.publicKey],
      ['VAPID_PRIVATE_KEY', saved.privateKey],
      ['VAPID_SUBJECT', saved.subject]
    ]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const envKeys = webpush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = envKeys.publicKey;
  process.env.VAPID_PRIVATE_KEY = envKeys.privateKey;
  process.env.VAPID_SUBJECT = 'https://example.invalid/push-contact';

  const envApp = await startApp(t, { useEnv: true });
  const envConfig = await envApp.request('/api/push/config');
  assert.equal(envConfig.json.configured, true);
  assert.equal(envConfig.json.publicKey, envKeys.publicKey);

  const explicitApp = await startApp(t);
  const explicitConfig = await explicitApp.request('/api/push/config');
  assert.equal(explicitConfig.json.configured, true);
  assert.equal(explicitConfig.json.publicKey, VAPID.publicKey);
  assert.notEqual(explicitConfig.json.publicKey, envKeys.publicKey);

  const brokenApp = await startApp(t, {
    pushOptions: { publicKey: 'not-a-key', privateKey: 'not-a-key', subject: VAPID_SUBJECT }
  });
  const broken = await brokenApp.request('/api/push/config');
  assert.equal(broken.json.configured, false);
  assert.equal(broken.json.publicKey, null);
  assert.match(broken.json.notice, /not configured/i);
});

test('unconfigured push is honestly disabled, rejects enrollment, and never sends', async (t) => {
  const options = { publicKey: '', privateKey: '', subject: '' };
  const ctx = await startApp(t, { pushOptions: options });
  const config = await ctx.request('/api/push/config');
  assert.equal(config.status, 200);
  assert.equal(config.json.configured, false);
  assert.equal(config.json.publicKey, null);
  assert.match(config.json.notice, /not configured/i);

  const student = await register(ctx, { username: 'student.off' });
  const request = client(ctx, student);
  const refused = await request('POST', '/api/push/subscriptions', subscriptionBody());
  assert.equal(refused.status, 409);
  assert.match(refused.json.error, /not configured/i);

  // Even pre-existing/migrated rows cannot cause delivery without keys.
  ctx.app.store.put('pushPreferences', {
    id: student.user.id, userId: student.user.id, enabled: true, homework: true, study: true,
    extraHelp: true, time: '07:00', timezone: 'America/New_York', updatedAt: new Date().toISOString()
  });
  seedSubscription(ctx.app.store, {
    userId: student.user.id, sessionId: sessionIdFrom(student.cookie)
  });
  let sourceCalls = 0;
  const worker = startWorker(t, ctx, {
    ...options,
    extraHelpNotifications: async () => {
      sourceCalls += 1;
      return [extraNotice(AT_1530)];
    },
    transport: async () => {
      throw new Error('synthetic transport must not be called without VAPID config');
    }
  });
  const result = await worker.stop.runOnce();
  assert.equal(result.configured, false);
  assert.equal(worker.calls.length, 0);
  assert.equal(sourceCalls, 0, 'the extra-help source is not consulted without keys');
  assert.equal(ctx.app.store.list('pushDeliveries').length, 0);
});

test('the real web-push request builder accepts the validated keys and digest options', () => {
  // No network: this builds the encrypted request locally to prove the VAPID
  // pair, browser keys and option names are accepted by the installed library.
  const details = webpush.generateRequestDetails(
    { endpoint: APPLE, keys: { p256dh: P256DH, auth: AUTH } },
    JSON.stringify({ title: 'ClassAmigo', kind: 'study', url: '/' }),
    {
      vapidDetails: {
        subject: VAPID_SUBJECT,
        publicKey: VAPID.publicKey,
        privateKey: VAPID.privateKey
      },
      timeout: 1000,
      TTL: 3600,
      urgency: 'normal',
      topic: 'digest-20261204'
    }
  );
  assert.equal(details.method, 'POST');
  assert.equal(details.endpoint, APPLE);
  assert.equal(details.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(details.headers.TTL, 3600);
  assert.equal(details.headers.Topic, 'digest-20261204');
  assert.match(String(details.headers.Authorization), /vapid/i);
  assert.ok(Buffer.isBuffer(details.body));
});

// ------------------------------------------------------------- preferences

test('push preferences default off and enforce the 07:00-21:00 school-time window', async (t) => {
  const ctx = await startApp(t);
  const student = await register(ctx, { username: 'student.prefs' });
  const request = client(ctx, student);

  const initial = await request('GET', '/api/push/preferences');
  assert.equal(initial.status, 200);
  assert.deepEqual(initial.json.item, {
    enabled: false,
    homework: false,
    overdue: false,
    study: false,
    extraHelp: false,
    time: '19:00',
    timezone: 'America/New_York'
  });

  // Mutating routes go through core's CSRF check.
  assert.equal((await ctx.request('/api/push/preferences', {
    method: 'PATCH', body: { enabled: true }, headers: { cookie: student.cookie }
  })).status, 403);
  assert.equal((await ctx.request('/api/push/preferences', {
    method: 'PATCH', body: { enabled: true }, headers: { cookie: student.cookie, 'x-csrf-token': 'wrong' }
  })).status, 403);

  const enabled = await setPreferences(ctx, student, {
    enabled: true, homework: true, overdue: true, study: true, extraHelp: true, time: '07:00'
  });
  assert.deepEqual(enabled, {
    enabled: true, homework: true, overdue: true, study: true, extraHelp: true,
    time: '07:00', timezone: 'America/New_York'
  });

  const partial = await setPreferences(ctx, student, { study: false });
  assert.equal(partial.study, false);
  assert.equal(partial.homework, true);
  assert.equal(partial.overdue, true);
  assert.equal(partial.enabled, true);

  for (const time of ['06:59', '21:01', '24:00', '7:00', '07:60', 'noon']) {
    const response = await request('PATCH', '/api/push/preferences', { time });
    assert.equal(response.status, 400, `time ${time}: ${response.text}`);
  }
  assert.equal((await request('PATCH', '/api/push/preferences', {
    timezone: 'Europe/London'
  })).status, 400);
  assert.equal((await request('PATCH', '/api/push/preferences', {
    enabled: 'yes'
  })).status, 400);
  assert.equal((await request('PATCH', '/api/push/preferences', {
    homework: 1
  })).status, 400);
  assert.equal((await request('PATCH', '/api/push/preferences', {
    overdue: 'yes'
  })).status, 400);
  assert.equal((await request('PATCH', '/api/push/preferences', {
    extraHelp: 'yes'
  })).status, 400);
  assert.equal((await request('PATCH', '/api/push/preferences', {})).status, 400);

  assert.equal((await setPreferences(ctx, student, { time: '21:00' })).time, '21:00');
  assert.equal((await setPreferences(ctx, student, { time: '07:00' })).time, '07:00');

  const persisted = await request('GET', '/api/push/preferences');
  assert.deepEqual(persisted.json.item, {
    enabled: true,
    homework: true,
    overdue: true,
    study: false,
    extraHelp: true,
    time: '07:00',
    timezone: 'America/New_York'
  });
});

test('extra-help push preference defaults off and is limited to student and teacher roles', async (t) => {
  const ctx = await startApp(t);
  const student = await register(ctx, { username: 'student.extra.prefs' });
  const teacher = await register(ctx, {
    username: 'teacher.extra.prefs', role: 'teacher'
  });
  const parent = await register(ctx, {
    username: 'parent.extra.prefs', role: 'parent'
  });

  assert.equal((await client(ctx, student)('GET', '/api/push/preferences')).json.item.extraHelp, false);
  assert.equal((await client(ctx, teacher)('GET', '/api/push/preferences')).json.item.extraHelp, false);
  assert.equal((await client(ctx, parent)('GET', '/api/push/preferences')).json.item.extraHelp, false);

  for (const session of [student, teacher]) {
    const updated = await setPreferences(ctx, session, { extraHelp: true });
    assert.equal(updated.extraHelp, true);
    const reloaded = await client(ctx, session)('GET', '/api/push/preferences');
    assert.equal(reloaded.json.item.extraHelp, true);
  }

  // Parents do not use extra help. Refuse opting in but still allow clearing a
  // stale flag left behind by a role change.
  const parentRequest = client(ctx, parent);
  const refused = await parentRequest('PATCH', '/api/push/preferences', { extraHelp: true });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error, /student|teacher/i);
  const cleared = await parentRequest('PATCH', '/api/push/preferences', { extraHelp: false });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.item.extraHelp, false);
});

// ----------------------------------------------------------- subscriptions

test('subscription enrollment binds to the user and active session and hides the endpoint', async (t) => {
  const ctx = await startApp(t);
  const student = await register(ctx, { username: 'student.enroll' });
  const response = await enroll(ctx, student);
  assert.ok(!response.text.includes(APPLE));
  assert.ok(!response.text.includes(P256DH));

  const stored = ctx.app.store.list('pushSubscriptions');
  assert.equal(stored.length, 1);
  assert.equal(stored[0].userId, student.user.id);
  assert.equal(stored[0].sessionId, sessionIdFrom(student.cookie));
  assert.notEqual(stored[0].id, stored[0].endpoint);
  assert.ok(!Object.hasOwn(stored[0], 'username'));
  assert.equal(stored[0].endpoint, APPLE);

  // Re-enrolling the same browser updates one row, never duplicates it.
  await enroll(ctx, student, APPLE);
  assert.equal(ctx.app.store.list('pushSubscriptions').length, 1);
  assert.equal(ctx.app.store.list('pushSubscriptions')[0].id, stored[0].id);

  const prefs = await client(ctx, student)('GET', '/api/push/preferences');
  assert.ok(!prefs.text.includes(APPLE));
  assert.ok(!prefs.text.includes(P256DH));

  // URL normalisation is shared by enrollment and deletion: an explicit :443
  // removes the same stored endpoint rather than leaving an orphaned device.
  const removed = await client(ctx, student)('DELETE', '/api/push/subscriptions', {
    endpoint: 'https://web.push.apple.com:443/wpush/v2/test-apple-token'
  });
  assert.equal(removed.status, 200);
  assert.equal(ctx.app.store.list('pushSubscriptions').length, 0);
});

test('subscription endpoint validation blocks SSRF, userinfo, ports, fragments and bad keys', async (t) => {
  const ctx = await startApp(t);
  const student = await register(ctx, { username: 'student.ssrf' });
  const request = client(ctx, student);

  const invalidEndpoints = [
    'http://web.push.apple.com/wpush/v2/token',
    'https://web.push.apple.com:8443/wpush/v2/token',
    'https://web.push.apple.com/wpush/v2/token#fragment',
    'https://user:pass@web.push.apple.com/wpush/v2/token',
    'https://web.push.apple.com@evil.example/wpush/v2/token',
    'https://web.push.apple.com.evil.example/wpush/v2/token',
    'https://evil.example/?next=web.push.apple.com',
    'https://sub.web.push.apple.com/wpush/v2/token',
    'https://localhost/wpush/v2/token',
    'https://127.0.0.1/wpush/v2/token',
    'https://10.0.0.8/wpush/v2/token',
    'https://[::1]/wpush/v2/token',
    'https://updates.push.services.mozilla.com.evil.example/wpush/v2/token',
    'https://fcm.googleapis.com:80/fcm/send/token',
    'file:///etc/passwd',
    `https://web.push.apple.com/${'a'.repeat(3000)}`,
    'not a url'
  ];

  for (const endpoint of invalidEndpoints) {
    const response = await request('POST', '/api/push/subscriptions', subscriptionBody(endpoint));
    assert.equal(response.status, 400, `${endpoint}: ${response.text}`);
    assert.ok(!response.text.includes(endpoint));
    assert.equal(ctx.app.store.list('pushSubscriptions').length, 0, endpoint);
  }

  const invalidBodies = [
    { endpoint: APPLE },
    { endpoint: APPLE, keys: { auth: AUTH } },
    { endpoint: APPLE, keys: { p256dh: P256DH } },
    { endpoint: APPLE, keys: { p256dh: 'A'.repeat(86), auth: AUTH } },
    { endpoint: APPLE, keys: { p256dh: P256DH, auth: 'A'.repeat(21) } },
    { endpoint: APPLE, keys: { p256dh: P256DH.slice(0, -1) + '+', auth: AUTH } },
    { endpoint: APPLE, keys: { p256dh: 123, auth: AUTH } },
    { endpoint: APPLE, keys: { p256dh: P256DH, auth: 'not base64!' } }
  ];
  for (const body of invalidBodies) {
    const response = await request('POST', '/api/push/subscriptions', body);
    assert.equal(response.status, 400, response.text);
    assert.equal(ctx.app.store.list('pushSubscriptions').length, 0);
  }

  for (const endpoint of [
    'https://web.push.apple.com:443/wpush/v2/test-apple-token',
    FCM,
    MOZILLA
  ]) {
    await enroll(ctx, student, endpoint);
  }
  assert.equal(ctx.app.store.list('pushSubscriptions').length, 3);
});

test('subscription storage is bounded per user and deletion cannot cross accounts', async (t) => {
  const ctx = await startApp(t);
  const owner = await register(ctx, { username: 'student.owner' });
  const other = await register(ctx, { username: 'student.other' });
  const ownerReq = client(ctx, owner);
  const otherReq = client(ctx, other);

  const endpoints = [];
  for (let index = 0; index < 5; index += 1) {
    const endpoint = `https://web.push.apple.com/wpush/v2/device-${index}`;
    endpoints.push(endpoint);
    await enroll(ctx, owner, endpoint);
  }
  const sixth = await ownerReq('POST', '/api/push/subscriptions', subscriptionBody(
    'https://web.push.apple.com/wpush/v2/device-6'
  ));
  assert.equal(sixth.status, 409);
  assert.match(sixth.json.error, /too many|device/i);
  assert.equal(ctx.app.store.list('pushSubscriptions').length, 5);

  // A different account cannot delete the owner's endpoint, and the response
  // does not reveal whether it existed.
  const foreignDelete = await otherReq('DELETE', '/api/push/subscriptions', {
    endpoint: endpoints[0]
  });
  assert.equal(foreignDelete.status, 200);
  assert.deepEqual(foreignDelete.json, { ok: true });
  assert.equal(ctx.app.store.list('pushSubscriptions').length, 5);

  const ownDelete = await ownerReq('DELETE', '/api/push/subscriptions', { endpoint: endpoints[0] });
  assert.equal(ownDelete.status, 200);
  assert.equal(ctx.app.store.list('pushSubscriptions').length, 4);
  assert.equal((await ownerReq('DELETE', '/api/push/subscriptions', {})).status, 400);
  assert.equal((await ownerReq('DELETE', '/api/push/subscriptions', {
    endpoint: 'http://web.push.apple.com/wpush/v2/device-0'
  })).status, 400);
  await enroll(ctx, owner, 'https://web.push.apple.com/wpush/v2/device-6');
  assert.equal(ctx.app.store.list('pushSubscriptions').length, 5);
});

// ---------------------------------------------------------------- delivery

test('worker sends one generic study digest inside the chosen window and durably dedupes per device', async (t) => {
  const ctx = await startApp(t);
  const student = await register(ctx, { username: 'student.study' });
  await setPreferences(ctx, student, {
    enabled: true, homework: false, study: true, time: '07:00'
  });
  await enroll(ctx, student, APPLE);
  await enroll(ctx, student, FCM);

  const worker = startWorker(t, ctx);
  const first = await worker.stop.runOnce();
  assert.equal(first.configured, true);
  assert.equal(worker.calls.length, 2);

  for (const call of worker.calls) {
    assert.equal(call.options.vapidDetails.publicKey, VAPID.publicKey);
    assert.equal(call.options.vapidDetails.subject, VAPID_SUBJECT);
    assert.ok(call.options.timeout > 0 && call.options.timeout <= 30000);
    assert.ok(call.options.TTL >= 0 && call.options.TTL <= 86400);
    const payload = payloadOf(call);
    assert.equal(payload.title, 'ClassAmigo');
    assert.equal(payload.kind, 'study');
    assert.match(payload.body, /study time/i);
    assert.doesNotMatch(payload.body.replaceAll('ClassAmigo', ''), /assignment|due tomorrow|grade|class/i);
    assert.equal(payload.url, '/');
    assert.equal(typeof payload.tag, 'string');
  }
  const endpoints = worker.calls.map((call) => call.subscription.endpoint).sort();
  assert.deepEqual(endpoints, [APPLE, FCM].sort());

  // Repeated ticks and a brand new worker over the same SQLite database are
  // both suppressed by the durable per-device/per-day claim.
  await worker.stop.runOnce();
  assert.equal(worker.calls.length, 2);
  const restarted = startWorker(t, ctx);
  await restarted.stop.runOnce();
  assert.equal(restarted.calls.length, 0);

  const deliveries = ctx.app.store.list('pushDeliveries');
  assert.equal(deliveries.length, 2);
  assert.ok(deliveries.every((entry) => entry.status === 'sent'));
  assert.ok(deliveries.every((entry) => entry.date === TODAY));
  assert.ok(deliveries.every((entry) => !('endpoint' in entry)));
});

test('worker never sends outside the chosen window and never catches up stale reminders', async (t) => {
  const ctx = await startApp(t);
  const student = await register(ctx, { username: 'student.window' });
  await setPreferences(ctx, student, {
    enabled: true, homework: false, study: true, time: '07:00'
  });
  await enroll(ctx, student);

  const early = startWorker(t, ctx, { at: AT_0659 });
  await early.stop.runOnce();
  assert.equal(early.calls.length, 0);

  const late = startWorker(t, ctx, { at: AT_0731 });
  await late.stop.runOnce();
  assert.equal(late.calls.length, 0);

  const stale = startWorker(t, ctx, { at: AT_0900 });
  await stale.stop.runOnce();
  assert.equal(stale.calls.length, 0);
  assert.equal(ctx.app.store.list('pushDeliveries').length, 0);

  const inWindow = startWorker(t, ctx, { at: AT_0720 });
  await inWindow.stop.runOnce();
  assert.equal(inWindow.calls.length, 1);
});

test('due-tomorrow digest stays generic while authenticated attention has scoped details', async (t) => {
  const ctx = await startApp(t);
  const student = await register(ctx, {
    username: 'student.homework', displayName: 'Private Display Name'
  });
  seedPersonalHomework(ctx.app.store, student.user.id, {
    id: 'due-tomorrow', title: 'Secret Worksheet Alpha', dueDate: TOMORROW
  });
  seedPersonalHomework(ctx.app.store, student.user.id, {
    id: 'due-today', title: 'Due Today Secret', dueDate: TODAY
  });
  seedPersonalHomework(ctx.app.store, student.user.id, {
    id: 'due-later', title: 'Due Later Secret', dueDate: addDays(TODAY, 2)
  });
  seedPersonalHomework(ctx.app.store, student.user.id, {
    id: 'done-tomorrow', title: 'Done Secret', dueDate: TOMORROW, done: true
  });
  seedPersonalHomework(ctx.app.store, student.user.id, {
    id: 'submitted-tomorrow', title: 'Submitted Secret', dueDate: TOMORROW, submitted: true
  });

  await setPreferences(ctx, student, {
    enabled: true, homework: true, study: false, time: '07:00'
  });
  await enroll(ctx, student);

  const attention = await getAttention(ctx, student);
  assert.equal(attention.dueTomorrow.count, 1);
  assert.equal(attention.dueTomorrow.label, 'Due tomorrow');
  assert.deepEqual(attention.dueTomorrow.items.map((item) => item.title), ['Secret Worksheet Alpha']);
  assert.equal(attention.overdue.count, 0);
  assert.equal(attention.total, 1);
  assert.equal(attention.date, TODAY);
  assert.equal(attention.tomorrow, TOMORROW);
  assert.equal(attention.timezone, 'America/New_York');

  const worker = startWorker(t, ctx);
  await worker.stop.runOnce();
  assert.equal(worker.calls.length, 1);
  const payload = payloadOf(worker.calls[0]);
  assert.equal(payload.kind, 'homework');
  assert.doesNotMatch(payload.body.replaceAll('ClassAmigo', ''), /\d|assignment due|Secret|Private|class/i);
  assert.ok(!worker.calls[0].payload.includes('Secret Worksheet Alpha'));
  assert.ok(!worker.calls[0].payload.includes('Private Display Name'));
  assert.ok(!worker.calls[0].payload.includes('Private Subject'));
  assert.ok(!worker.calls[0].payload.includes('Private instructions'));

  // The digest is aggregate: it must not carry assignment ids, class names or
  // the owner's account name anywhere in the payload.
  const seed = privateSeedText(ctx);
  for (const forbidden of ['Secret Worksheet Alpha', 'Private Display Name', 'Private Subject', 'Due Today Secret', 'Due Later Secret']) {
    assert.ok(seed.includes(forbidden), 'test seed actually contains the private text');
    assert.ok(!worker.calls[0].payload.includes(forbidden));
  }
});

test('student attention counts only own overdue work and the digest payload stays generic', async (t) => {
  const ctx = await startApp(t);
  const admin = await makeAdmin(ctx);
  const teacher = await register(ctx, { username: 'teacher.attn.student', role: 'teacher' });
  const otherTeacher = await register(ctx, { username: 'teacher.attn.other', role: 'teacher' });
  const student = await register(ctx, { username: 'student.attn', displayName: 'Private Student' });
  const other = await register(ctx, { username: 'student.attn.other' });
  await verify(ctx, admin, teacher.user.id);
  await verify(ctx, admin, otherTeacher.user.id);
  await verify(ctx, admin, student.user.id);
  await verify(ctx, admin, other.user.id);

  const classId = seedClass(ctx, { id: 'class-student-attn', teacherId: teacher.user.id });
  const otherClass = seedClass(ctx, {
    id: 'class-other-attn', teacherId: otherTeacher.user.id, title: 'Other Period'
  });
  const removedClass = seedClass(ctx, {
    id: 'class-removed-attn', teacherId: teacher.user.id, title: 'Removed Period'
  });
  joinClass(ctx, classId, student.user.id, 'approved', {
    createdAt: '2026-09-01T00:00:00.000Z',
    approvedAt: '2026-09-01T00:00:00.000Z'
  });
  joinClass(ctx, otherClass, other.user.id, 'approved');
  joinClass(ctx, removedClass, student.user.id, 'removed');

  seedPersonalHomework(ctx.app.store, student.user.id, {
    id: 'personal-overdue', title: 'Personal Overdue Visible', dueDate: YESTERDAY
  });
  seedPersonalHomework(ctx.app.store, student.user.id, {
    id: 'personal-tomorrow', title: 'Personal Tomorrow Visible', dueDate: TOMORROW
  });
  seedPersonalHomework(ctx.app.store, student.user.id, {
    id: 'personal-done', title: 'Personal Done', dueDate: YESTERDAY, done: true
  });
  seedPersonalHomework(ctx.app.store, student.user.id, {
    id: 'personal-submitted', title: 'Personal Submitted', dueDate: YESTERDAY, submitted: true
  });
  seedPersonalHomework(ctx.app.store, student.user.id, {
    id: 'personal-today', title: 'Personal Today', dueDate: TODAY
  });
  seedPersonalHomework(ctx.app.store, other.user.id, {
    id: 'other-personal-overdue', title: 'Other Student Personal', dueDate: YESTERDAY
  });

  seedClassHomework(ctx, teacher.user.id, classId, {
    id: 'class-overdue', title: 'Class Overdue Visible', dueDate: YESTERDAY,
    createdAt: '2026-10-01T00:00:00.000Z'
  });
  seedClassHomework(ctx, teacher.user.id, classId, {
    id: 'class-old', title: 'Class Old Before Enrollment', dueDate: YESTERDAY,
    createdAt: '2026-08-01T00:00:00.000Z'
  });
  seedClassHomework(ctx, teacher.user.id, classId, {
    id: 'class-done', title: 'Class Done', dueDate: YESTERDAY,
    createdAt: '2026-10-01T00:00:00.000Z'
  });
  seedHomeworkState(ctx.app.store, 'class-done', student.user.id, { done: true });
  seedClassHomework(ctx, teacher.user.id, classId, {
    id: 'class-submitted', title: 'Class Submitted', dueDate: YESTERDAY,
    createdAt: '2026-10-01T00:00:00.000Z'
  });
  seedHomeworkState(ctx.app.store, 'class-submitted', student.user.id, { submitted: true });
  seedClassHomework(ctx, otherTeacher.user.id, otherClass, {
    id: 'other-class-overdue', title: 'Other Class Overdue', dueDate: YESTERDAY
  });
  seedClassHomework(ctx, teacher.user.id, removedClass, {
    id: 'removed-class-overdue', title: 'Removed Membership Overdue', dueDate: YESTERDAY
  });

  const attention = await getAttention(ctx, student);
  assert.equal(attention.overdue.count, 2);
  assert.equal(attention.overdue.label, 'Needs checking');
  assert.match(attention.overdue.notice, /no submission recorded here/i);
  assert.match(attention.overdue.notice, /not a verified missing-schoolwork report/i);
  assert.match(attention.notice, /in-app records only/i);
  assert.equal(attention.dueTomorrow.count, 1);
  assert.equal(attention.total, 3);
  assert.equal(attention.date, TODAY);
  assert.equal(attention.tomorrow, TOMORROW);
  assert.equal(attention.timezone, 'America/New_York');
  assert.deepEqual(
    attention.overdue.items.map((item) => item.title).sort(),
    ['Class Overdue Visible', 'Personal Overdue Visible']
  );
  assert.deepEqual(
    attention.dueTomorrow.items.map((item) => item.title),
    ['Personal Tomorrow Visible']
  );
  for (const item of attention.overdue.items) {
    assert.equal(item.status, 'needs_checking');
    assert.equal(item.dueStatus, 'overdue');
    assert.equal(item.childId, null);
    assert.equal(item.studentId, null);
    assert.ok(!('instructions' in item));
    assert.ok(!('submissionText' in item));
  }
  const classItem = attention.overdue.items.find((item) => item.homeworkId === 'class-overdue');
  assert.equal(classItem.classId, classId);
  assert.equal(classItem.className, 'Biology 2');
  const serialized = JSON.stringify(attention);
  for (const forbidden of [
    'Other Student Personal', 'Other Class Overdue', 'Removed Membership Overdue',
    'Class Old Before Enrollment', 'Class Done', 'Class Submitted', 'Personal Done',
    'Personal Submitted', 'Personal Today'
  ]) {
    assert.ok(!serialized.includes(forbidden), forbidden);
  }

  await setPreferences(ctx, student, {
    enabled: true, homework: false, overdue: true, study: false, time: '07:00'
  });
  await enroll(ctx, student);
  const worker = startWorker(t, ctx);
  await worker.stop.runOnce();
  assert.equal(worker.calls.length, 1);
  const payload = payloadOf(worker.calls[0]);
  assert.equal(payload.kind, 'homework');
  assert.match(payload.body, /needs checking/i);
  assert.doesNotMatch(payload.body, /\d|Personal Overdue Visible|Class Overdue Visible|Biology 2/);
  assert.ok(!worker.calls[0].payload.includes('Private Student'));
  assert.ok(!worker.calls[0].payload.includes('student.attn'));
});

test('parent attention is limited to approved linked-child class work and current grants', async (t) => {
  const ctx = await startApp(t);
  const admin = await makeAdmin(ctx);
  const teacher = await register(ctx, { username: 'teacher.attn.parent', role: 'teacher' });
  const otherTeacher = await register(ctx, { username: 'teacher.attn.pother', role: 'teacher' });
  const child = await register(ctx, { username: 'child.attn', displayName: 'Linked Child' });
  const otherChild = await register(ctx, { username: 'child.attn.other', displayName: 'Other Family Child' });
  const parent = await register(ctx, { username: 'parent.attn', role: 'parent' });
  await verify(ctx, admin, teacher.user.id);
  await verify(ctx, admin, otherTeacher.user.id);
  await verify(ctx, admin, child.user.id);
  await verify(ctx, admin, otherChild.user.id);
  await verify(ctx, admin, parent.user.id);

  const classId = seedClass(ctx, { id: 'class-parent-attn', teacherId: teacher.user.id });
  const otherClass = seedClass(ctx, {
    id: 'class-parent-other', teacherId: otherTeacher.user.id, title: 'Other Family Class'
  });
  joinClass(ctx, classId, child.user.id, 'approved', {
    createdAt: '2026-09-01T00:00:00.000Z',
    approvedAt: '2026-09-01T00:00:00.000Z'
  });
  joinClass(ctx, otherClass, otherChild.user.id, 'approved');
  const link = {
    id: 'link-attn', parentId: parent.user.id, childId: child.user.id, status: 'approved',
    requestedAt: new Date().toISOString(), approvedAt: new Date().toISOString(), approvedBy: admin.user.id
  };
  ctx.app.store.put('familyLinks', link);

  seedClassHomework(ctx, teacher.user.id, classId, {
    id: 'child-class-overdue', title: 'Child Class Overdue', dueDate: YESTERDAY,
    createdAt: '2026-10-01T00:00:00.000Z'
  });
  seedClassHomework(ctx, teacher.user.id, classId, {
    id: 'child-old', title: 'Child Old Before Enrollment', dueDate: YESTERDAY,
    createdAt: '2026-08-01T00:00:00.000Z'
  });
  seedClassHomework(ctx, teacher.user.id, classId, {
    id: 'child-done', title: 'Child Done', dueDate: YESTERDAY,
    createdAt: '2026-10-01T00:00:00.000Z'
  });
  seedHomeworkState(ctx.app.store, 'child-done', child.user.id, { done: true });
  seedClassHomework(ctx, teacher.user.id, classId, {
    id: 'child-submitted', title: 'Child Submitted', dueDate: YESTERDAY,
    createdAt: '2026-10-01T00:00:00.000Z'
  });
  seedHomeworkState(ctx.app.store, 'child-submitted', child.user.id, { submitted: true });
  seedPersonalHomework(ctx.app.store, child.user.id, {
    id: 'child-personal', title: 'Child Personal Not Visible', dueDate: YESTERDAY
  });
  seedClassHomework(ctx, otherTeacher.user.id, otherClass, {
    id: 'other-family-work', title: 'Other Family Class Work', dueDate: YESTERDAY
  });

  const attention = await getAttention(ctx, parent);
  assert.equal(attention.overdue.count, 1);
  assert.equal(attention.overdue.items[0].title, 'Child Class Overdue');
  assert.equal(attention.overdue.items[0].childId, child.user.id);
  assert.equal(attention.overdue.items[0].childName, 'Linked Child');
  assert.equal(attention.overdue.items[0].studentId, null);
  assert.equal(attention.overdue.items[0].className, 'Biology 2');
  const serialized = JSON.stringify(attention);
  for (const forbidden of [
    'Child Personal Not Visible', 'Other Family Class Work', 'Other Family Child',
    'Child Old Before Enrollment', 'Child Done', 'Child Submitted'
  ]) {
    assert.ok(!serialized.includes(forbidden), forbidden);
  }

  await setPreferences(ctx, parent, {
    enabled: true, homework: false, overdue: true, study: false, time: '07:00'
  });
  await enroll(ctx, parent);
  const worker = startWorker(t, ctx);
  await worker.stop.runOnce();
  assert.equal(worker.calls.length, 1);
  assert.equal(payloadOf(worker.calls[0]).kind, 'homework');
  assert.doesNotMatch(payloadOf(worker.calls[0]).body, /\d|Child Class Overdue|Linked Child|Biology 2/);

  // Revocation and removal are checked on every read, including future digs.
  ctx.app.store.put('familyLinks', { ...link, status: 'revoked' });
  assert.equal((await getAttention(ctx, parent)).overdue.count, 0);
  const revokedWorker = startWorker(t, ctx, { at: AT_NEXT_DAY });
  await revokedWorker.stop.runOnce();
  assert.equal(revokedWorker.calls.length, 0);

  ctx.app.store.put('familyLinks', link);
  joinClass(ctx, classId, child.user.id, 'removed');
  assert.equal((await getAttention(ctx, parent)).overdue.count, 0);
  const removedWorker = startWorker(t, ctx, { at: AT_NEXT_DAY });
  await removedWorker.stop.runOnce();
  assert.equal(removedWorker.calls.length, 0);
  joinClass(ctx, classId, child.user.id, 'approved', {
    createdAt: '2026-09-01T00:00:00.000Z',
    approvedAt: '2026-09-01T00:00:00.000Z'
  });
});

test('teacher attention is limited to current approved pupils in own active classes', async (t) => {
  const ctx = await startApp(t);
  const admin = await makeAdmin(ctx);
  const teacher = await register(ctx, { username: 'teacher.attn.own', displayName: 'Teacher Own', role: 'teacher' });
  const otherTeacher = await register(ctx, { username: 'teacher.attn.other2', role: 'teacher' });
  const unverifiedTeacher = await register(ctx, { username: 'teacher.attn.pending', role: 'teacher' });
  const pupilOne = await register(ctx, { username: 'pupil.attn.one', displayName: 'Pupil One' });
  const pupilTwo = await register(ctx, { username: 'pupil.attn.two', displayName: 'Pupil Two' });
  const pendingPupil = await register(ctx, { username: 'pupil.attn.pending' });
  const removedPupil = await register(ctx, { username: 'pupil.attn.removed' });
  const unverifiedPupil = await register(ctx, { username: 'pupil.attn.unverified' });
  const otherPupil = await register(ctx, { username: 'pupil.attn.other' });
  for (const session of [teacher, otherTeacher, pupilOne, pupilTwo, pendingPupil, removedPupil, otherPupil]) {
    await verify(ctx, admin, session.user.id);
  }
  await verify(ctx, admin, teacher.user.id);

  const classId = seedClass(ctx, {
    id: 'class-teacher-attn', teacherId: teacher.user.id, title: 'Own Biology'
  });
  const otherClass = seedClass(ctx, {
    id: 'class-teacher-other', teacherId: otherTeacher.user.id, title: 'Other Chemistry'
  });
  const archivedClass = seedClass(ctx, {
    id: 'class-teacher-archived', teacherId: teacher.user.id, title: 'Archived Own', archived: true
  });
  const unverifiedClass = seedClass(ctx, {
    id: 'class-teacher-unverified', teacherId: unverifiedTeacher.user.id, title: 'Unverified Own'
  });
  joinClass(ctx, classId, pupilOne.user.id, 'approved', {
    createdAt: '2026-08-01T00:00:00.000Z',
    approvedAt: '2026-08-01T00:00:00.000Z'
  });
  joinClass(ctx, classId, pupilTwo.user.id, 'approved', {
    createdAt: '2026-10-01T00:00:00.000Z',
    approvedAt: '2026-10-01T00:00:00.000Z'
  });
  joinClass(ctx, classId, pendingPupil.user.id, 'pending');
  joinClass(ctx, classId, removedPupil.user.id, 'removed');
  joinClass(ctx, classId, unverifiedPupil.user.id, 'approved');
  joinClass(ctx, otherClass, otherPupil.user.id, 'approved');
  joinClass(ctx, archivedClass, pupilOne.user.id, 'approved');
  joinClass(ctx, unverifiedClass, pupilOne.user.id, 'approved');

  seedPersonalHomework(ctx.app.store, teacher.user.id, {
    id: 'teacher-personal', title: 'Teacher Personal Not Alerted', dueDate: YESTERDAY
  });
  seedClassHomework(ctx, teacher.user.id, classId, {
    id: 'own-current', title: 'Own Current Overdue', dueDate: YESTERDAY,
    createdAt: '2026-10-15T00:00:00.000Z'
  });
  seedClassHomework(ctx, teacher.user.id, classId, {
    id: 'own-old-for-one', title: 'Old For One Pupil', dueDate: YESTERDAY,
    createdAt: '2026-09-01T00:00:00.000Z'
  });
  seedClassHomework(ctx, teacher.user.id, classId, {
    id: 'own-done-one', title: 'Done By Pupil One', dueDate: YESTERDAY,
    createdAt: '2026-10-15T00:00:00.000Z'
  });
  seedHomeworkState(ctx.app.store, 'own-done-one', pupilOne.user.id, { done: true });
  seedClassHomework(ctx, teacher.user.id, classId, {
    id: 'own-submitted-two', title: 'Submitted By Pupil Two', dueDate: YESTERDAY,
    createdAt: '2026-10-15T00:00:00.000Z'
  });
  seedHomeworkState(ctx.app.store, 'own-submitted-two', pupilTwo.user.id, { submitted: true });
  seedClassHomework(ctx, teacher.user.id, classId, {
    id: 'own-due-today', title: 'Own Due Today', dueDate: TODAY,
    createdAt: '2026-10-15T00:00:00.000Z'
  });
  seedClassHomework(ctx, otherTeacher.user.id, otherClass, {
    id: 'other-class-attn', title: 'Other Class Overdue', dueDate: YESTERDAY
  });
  seedClassHomework(ctx, teacher.user.id, archivedClass, {
    id: 'archived-class-attn', title: 'Archived Class Overdue', dueDate: YESTERDAY
  });
  seedClassHomework(ctx, unverifiedTeacher.user.id, unverifiedClass, {
    id: 'unverified-class-attn', title: 'Unverified Class Overdue', dueDate: YESTERDAY
  });

  const attention = await getAttention(ctx, teacher);
  // own-current: both pupils; own-old-for-one: pupil one only because it
  // predates pupil two's enrollment; own-done-one: pupil two only;
  // own-submitted-two: pupil one only.
  assert.equal(attention.overdue.count, 5);
  assert.equal(attention.overdue.items.filter((item) => item.homeworkId === 'own-current').length, 2);
  assert.equal(attention.overdue.items.filter((item) => item.homeworkId === 'own-old-for-one').length, 1);
  assert.equal(attention.overdue.items.filter((item) => item.homeworkId === 'own-done-one').length, 1);
  assert.equal(attention.overdue.items.filter((item) => item.homeworkId === 'own-submitted-two').length, 1);
  const pupilIds = new Set(attention.overdue.items.map((item) => item.studentId));
  assert.deepEqual([...pupilIds].sort(), [pupilOne.user.id, pupilTwo.user.id].sort());
  assert.ok(attention.overdue.items.every((item) => item.classId === classId));
  assert.ok(attention.overdue.items.every((item) => item.studentName));
  assert.ok(attention.overdue.items.every((item) => item.childId === null));
  const serialized = JSON.stringify(attention);
  for (const forbidden of [
    'Teacher Personal Not Alerted', 'Other Class Overdue', 'Own Due Today',
    'Archived Class Overdue', 'Unverified Class Overdue',
    'pupil.attn.pending', 'pupil.attn.removed', 'pupil.attn.unverified', 'pupil.attn.other'
  ]) {
    assert.ok(!serialized.includes(forbidden), forbidden);
  }
  assert.equal((await getAttention(ctx, unverifiedTeacher)).overdue.count, 0);

  // The other teacher sees only their own class and pupil.
  const otherAttention = await getAttention(ctx, otherTeacher);
  assert.equal(otherAttention.overdue.count, 1);
  assert.equal(otherAttention.overdue.items[0].title, 'Other Class Overdue');
  assert.equal(otherAttention.overdue.items[0].studentId, otherPupil.user.id);
  assert.ok(!JSON.stringify(otherAttention).includes('Own Current Overdue'));

  await setPreferences(ctx, teacher, {
    enabled: true, homework: false, overdue: true, study: false, time: '07:00'
  });
  await enroll(ctx, teacher);
  const worker = startWorker(t, ctx);
  await worker.stop.runOnce();
  assert.equal(worker.calls.length, 1);
  assert.equal(payloadOf(worker.calls[0]).kind, 'homework');
  const payload = worker.calls[0].payload;
  assert.doesNotMatch(payload, /Own Current Overdue|Pupil One|Pupil Two|Own Biology/);
});

test('one combined digest covers tomorrow, overdue and study only after overdue opt-in', async (t) => {
  const ctx = await startApp(t);
  const student = await register(ctx, { username: 'student.cmb.attn' });
  seedPersonalHomework(ctx.app.store, student.user.id, {
    id: 'combined-tomorrow', title: 'Combined Tomorrow Secret', dueDate: TOMORROW
  });
  seedPersonalHomework(ctx.app.store, student.user.id, {
    id: 'combined-overdue', title: 'Combined Overdue Secret', dueDate: YESTERDAY
  });
  await setPreferences(ctx, student, {
    enabled: true, homework: false, overdue: false, study: false, time: '07:00'
  });
  await enroll(ctx, student);

  // The new overdue channel is opt-in; tomorrow is off and study is off.
  const defaultOff = startWorker(t, ctx);
  await defaultOff.stop.runOnce();
  assert.equal(defaultOff.calls.length, 0);
  assert.equal(ctx.app.store.list('pushDeliveries').length, 0);

  const attention = await getAttention(ctx, student);
  assert.equal(attention.overdue.count, 1);
  assert.equal(attention.dueTomorrow.count, 1);
  assert.equal(attention.total, 2);

  await setPreferences(ctx, student, {
    enabled: true, homework: true, overdue: true, study: true, time: '07:00'
  });
  const worker = startWorker(t, ctx);
  await worker.stop.runOnce();
  assert.equal(worker.calls.length, 1, 'one combined digest, not per-assignment spam');
  const payload = worker.calls[0].payload;
  const parsed = payloadOf(worker.calls[0]);
  assert.equal(parsed.kind, 'homework');
  assert.doesNotMatch(parsed.body, /\d|Combined Tomorrow Secret|Combined Overdue Secret|student\.combined/);
  assert.ok(!payload.includes('Combined Tomorrow Secret'));
  assert.ok(!payload.includes('Combined Overdue Secret'));
});

test('worker re-checks current class membership, teacher status and family links', async (t) => {
  {
    const ctx = await startApp(t);
    const admin = await makeAdmin(ctx);
    const teacher = await register(ctx, { username: 'teacher.allowed', role: 'teacher' });
    const student = await register(ctx, { username: 'student.allowed' });
    await verify(ctx, admin, teacher.user.id);
    await verify(ctx, admin, student.user.id);
    const classId = seedClass(ctx, { teacherId: teacher.user.id });
    joinClass(ctx, classId, student.user.id);
    seedClassHomework(ctx, teacher.user.id, classId);
    await setPreferences(ctx, student, {
      enabled: true, homework: true, study: false, time: '07:00'
    });
    await enroll(ctx, student);
    const worker = startWorker(t, ctx);
    await worker.stop.runOnce();
    assert.equal(worker.calls.length, 1);
    const attention = await getAttention(ctx, student);
    assert.equal(attention.dueTomorrow.count, 1);
    assert.equal(payloadOf(worker.calls[0]).kind, 'homework');
    assert.doesNotMatch(payloadOf(worker.calls[0]).body, /\d/);
  }

  {
    const ctx = await startApp(t);
    const admin = await makeAdmin(ctx);
    const teacher = await register(ctx, { username: 'teacher.removed', role: 'teacher' });
    const student = await register(ctx, { username: 'student.removed' });
    await verify(ctx, admin, teacher.user.id);
    await verify(ctx, admin, student.user.id);
    const classId = seedClass(ctx, { teacherId: teacher.user.id });
    joinClass(ctx, classId, student.user.id, 'removed');
    seedClassHomework(ctx, teacher.user.id, classId);
    await setPreferences(ctx, student, {
      enabled: true, homework: true, study: false, time: '07:00'
    });
    await enroll(ctx, student);
    const worker = startWorker(t, ctx);
    await worker.stop.runOnce();
    assert.equal(worker.calls.length, 0);
  }

  {
    const ctx = await startApp(t);
    const admin = await makeAdmin(ctx);
    const teacher = await register(ctx, { username: 'teacher.parent', role: 'teacher' });
    const child = await register(ctx, { username: 'child.linked' });
    const parent = await register(ctx, { username: 'parent.linked', role: 'parent' });
    await verify(ctx, admin, teacher.user.id);
    await verify(ctx, admin, child.user.id);
    await verify(ctx, admin, parent.user.id);
    const classId = seedClass(ctx, { teacherId: teacher.user.id });
    joinClass(ctx, classId, child.user.id);
    seedClassHomework(ctx, teacher.user.id, classId);
    ctx.app.store.put('familyLinks', {
      id: 'link-live', parentId: parent.user.id, childId: child.user.id, status: 'approved',
      requestedAt: new Date().toISOString(), approvedAt: new Date().toISOString(), approvedBy: admin.user.id
    });
    await setPreferences(ctx, parent, {
      enabled: true, homework: true, study: false, time: '07:00'
    });
    await enroll(ctx, parent);
    const worker = startWorker(t, ctx);
    await worker.stop.runOnce();
    assert.equal(worker.calls.length, 1);
    const attention = await getAttention(ctx, parent);
    assert.equal(attention.dueTomorrow.count, 1);
    assert.equal(payloadOf(worker.calls[0]).kind, 'homework');
    assert.doesNotMatch(payloadOf(worker.calls[0]).body, /\d/);
    assert.ok(!worker.calls[0].payload.includes('child.linked'));
  }

  {
    const ctx = await startApp(t);
    const admin = await makeAdmin(ctx);
    const teacher = await register(ctx, { username: 'teacher.revoked', role: 'teacher' });
    const child = await register(ctx, { username: 'child.revoked' });
    const parent = await register(ctx, { username: 'parent.revoked', role: 'parent' });
    await verify(ctx, admin, teacher.user.id);
    await verify(ctx, admin, child.user.id);
    await verify(ctx, admin, parent.user.id);
    const classId = seedClass(ctx, { teacherId: teacher.user.id });
    joinClass(ctx, classId, child.user.id);
    seedClassHomework(ctx, teacher.user.id, classId);
    ctx.app.store.put('familyLinks', {
      id: 'link-revoked', parentId: parent.user.id, childId: child.user.id, status: 'revoked',
      requestedAt: new Date().toISOString(), approvedAt: null, approvedBy: null
    });
    await setPreferences(ctx, parent, {
      enabled: true, homework: true, study: false, time: '07:00'
    });
    await enroll(ctx, parent);
    const worker = startWorker(t, ctx);
    await worker.stop.runOnce();
    assert.equal(worker.calls.length, 0);
  }
});

test('study encouragement is independent, while homework-only stays silent without unfinished work', async (t) => {
  {
    const ctx = await startApp(t);
    const student = await register(ctx, { username: 'student.both' });
    await setPreferences(ctx, student, {
      enabled: true, homework: true, study: true, time: '07:00'
    });
    await enroll(ctx, student);
    const worker = startWorker(t, ctx);
    await worker.stop.runOnce();
    assert.equal(worker.calls.length, 1);
    const body = payloadOf(worker.calls[0]).body;
    assert.match(body, /study time/i);
    assert.doesNotMatch(body, /assignment/i);
  }

  {
    const ctx = await startApp(t);
    const student = await register(ctx, { username: 'student.homeworkonly' });
    await setPreferences(ctx, student, {
      enabled: true, homework: true, study: false, time: '07:00'
    });
    await enroll(ctx, student);
    const worker = startWorker(t, ctx);
    await worker.stop.runOnce();
    assert.equal(worker.calls.length, 0);
    assert.equal(ctx.app.store.list('pushDeliveries').length, 0);
  }

  {
    const ctx = await startApp(t);
    const student = await register(ctx, { username: 'student.combined' });
    seedPersonalHomework(ctx.app.store, student.user.id, { dueDate: TOMORROW });
    await setPreferences(ctx, student, {
      enabled: true, homework: true, study: true, time: '07:00'
    });
    await enroll(ctx, student);
    const worker = startWorker(t, ctx);
    await worker.stop.runOnce();
    assert.equal(worker.calls.length, 1);
    const body = payloadOf(worker.calls[0]).body;
    assert.equal(payloadOf(worker.calls[0]).kind, 'homework');
    assert.doesNotMatch(body, /\d|assignment due/i);
  }
});

test('default-off permissions and a disabled channel block even a live device', async (t) => {
  const ctx = await startApp(t);
  const student = await register(ctx, { username: 'student.optin' });
  await enroll(ctx, student);

  // No preference row at all: defaults must not deliver.
  const untouched = startWorker(t, ctx);
  await untouched.stop.runOnce();
  assert.equal(untouched.calls.length, 0);

  // enabled true alone is not consent for either content channel.
  await setPreferences(ctx, student, { enabled: true, homework: false, study: false });
  const noChannel = startWorker(t, ctx);
  await noChannel.stop.runOnce();
  assert.equal(noChannel.calls.length, 0);

  // Turning enabled off wins even when a channel remains on.
  await setPreferences(ctx, student, { enabled: false, study: true });
  const disabled = startWorker(t, ctx);
  await disabled.stop.runOnce();
  assert.equal(disabled.calls.length, 0);
  assert.equal(ctx.app.store.list('pushDeliveries').length, 0);
});

test('extra-help delivery is independent of the daily digest time and stays generic', async (t) => {
  const ctx = await startApp(t);
  const student = await register(ctx, {
    username: 'student.extra.worker', displayName: 'Private Student Name'
  });
  await setExtraHelpPreferences(ctx, student);
  await enroll(ctx, student, APPLE);
  await enroll(ctx, student, FCM);
  const notice = extraNotice(AT_1530);

  const worker = startWorker(t, ctx, {
    at: AT_1530,
    extraHelpNotifications: async () => [notice]
  });
  const summary = await worker.stop.runOnce();
  assert.equal(summary.configured, true);
  assert.equal(worker.calls.length, 2, 'one extra-help alert per eligible device');

  for (const call of worker.calls) {
    const payload = payloadOf(call);
    assert.equal(payload.title, 'Extra help update');
    assert.equal(payload.body, 'Open ClassAmigo for details.');
    assert.equal(payload.kind, 'extra-help');
    assert.equal(payload.url, '/');
    const serialized = JSON.stringify(payload);
    for (const secret of [
      'Private Student Name', 'Private Biology extra help', 'Room 204',
      'Private Teacher', 'session-private-1', 'class-bio'
    ]) {
      assert.ok(!serialized.includes(secret), `payload leaked ${secret}`);
    }
  }

  // The extra-help path is separate from the digest window: preference.time is
  // 19:00 but this tick is 15:30. Repeated ticks and a fresh worker process are
  // deduped per device + notice by the durable claim.
  await worker.stop.runOnce();
  assert.equal(worker.calls.length, 2);
  const restarted = startWorker(t, ctx, {
    at: AT_1530,
    extraHelpNotifications: async () => [notice]
  });
  await restarted.stop.runOnce();
  assert.equal(restarted.calls.length, 0);

  const deliveries = ctx.app.store.list('pushDeliveries');
  assert.equal(deliveries.length, 2);
  assert.ok(deliveries.every((entry) => entry.channel === 'extra-help'));
  assert.ok(deliveries.every((entry) => entry.status === 'sent'));
  assert.ok(deliveries.every((entry) => !('endpoint' in entry)));
  assert.ok(deliveries.every((entry) => !JSON.stringify(entry).includes('session-private-1')));
});

test('extra-help sends only inside the daytime window and never after notice expiry', async (t) => {
  const cases = [
    { name: 'before window', at: AT_0659, noticeAt: AT_0659, expected: 0 },
    { name: 'after window', at: AT_2101, noticeAt: AT_2101, expected: 0 },
    {
      name: 'expired before tick',
      at: AT_1530,
      noticeAt: AT_1530,
      overrides: { expiresAt: new Date(AT_1530.getTime() - 60_000).toISOString() },
      expected: 0
    },
    { name: 'inside window', at: AT_1530, noticeAt: AT_1530, expected: 1 },
    { name: 'window edge', at: AT_2100, noticeAt: AT_2100, expected: 1 }
  ];

  for (const [index, entry] of cases.entries()) {
    const ctx = await startApp(t);
    const student = await register(ctx, { username: `student.extra.window${index}` });
    await setExtraHelpPreferences(ctx, student);
    await enroll(ctx, student);
    const notice = extraNotice(entry.noticeAt, {
      id: `notice-window-${index}`,
      ...entry.overrides
    });
    const worker = startWorker(t, ctx, {
      at: entry.at,
      extraHelpNotifications: async () => [notice]
    });
    await worker.stop.runOnce();
    assert.equal(worker.calls.length, entry.expected, entry.name);
    if (entry.expected === 0) {
      assert.equal(ctx.app.store.list('pushDeliveries').length, 0, entry.name);
    }
  }
});

test('extra-help opt-out and unconfigured push block delivery without touching in-app notices', async (t) => {
  const ctx = await startApp(t);
  const student = await register(ctx, { username: 'student.extra.optout' });
  await enroll(ctx, student);
  let notice = extraNotice(AT_1530);
  let sourceCalls = 0;
  const source = async () => {
    sourceCalls += 1;
    return [notice];
  };

  // No preference row means default off, even with a selectable source.
  const untouched = startWorker(t, ctx, { at: AT_1530, extraHelpNotifications: source });
  await untouched.stop.runOnce();
  assert.equal(untouched.calls.length, 0);

  await setExtraHelpPreferences(ctx, student, { extraHelp: false });
  const optedOut = startWorker(t, ctx, { at: AT_1530, extraHelpNotifications: source });
  await optedOut.stop.runOnce();
  assert.equal(optedOut.calls.length, 0);

  await setExtraHelpPreferences(ctx, student, { extraHelp: true });
  const optedIn = startWorker(t, ctx, { at: AT_1530, extraHelpNotifications: source });
  await optedIn.stop.runOnce();
  assert.equal(optedIn.calls.length, 1);
  assert.equal(sourceCalls, 2, 'ineligible preferences are skipped before sourcing');

  await setExtraHelpPreferences(ctx, student, { enabled: false });
  notice = extraNotice(AT_1530, { id: 'notice-after-global-off' });
  const globallyOff = startWorker(t, ctx, { at: AT_1530, extraHelpNotifications: source });
  await globallyOff.stop.runOnce();
  assert.equal(globallyOff.calls.length, 0);
  assert.equal(ctx.app.store.list('pushSubscriptions').length, 1);
});

test('extra-help revalidates role, membership and active session before every send', async (t) => {
  {
    const ctx = await startApp(t);
    const parent = await register(ctx, { username: 'parent.extra.worker', role: 'parent' });
    await enroll(ctx, parent);
    ctx.app.store.put('pushPreferences', {
      id: parent.user.id,
      userId: parent.user.id,
      enabled: true,
      homework: false,
      overdue: false,
      study: false,
      extraHelp: true,
      time: '19:00',
      timezone: 'America/New_York',
      updatedAt: new Date().toISOString()
    });
    const worker = startWorker(t, ctx, {
      at: AT_1530,
      extraHelpNotifications: async () => [extraNotice(AT_1530)]
    });
    await worker.stop.runOnce();
    assert.equal(worker.calls.length, 0, 'parent role is never opted in by the API or worker');
  }

  {
    const ctx = await startApp(t);
    const student = await register(ctx, { username: 'student.extra.logout' });
    await setExtraHelpPreferences(ctx, student);
    await enroll(ctx, student);
    assert.equal((await client(ctx, student)('POST', '/api/auth/logout')).status, 200);
    const worker = startWorker(t, ctx, {
      at: AT_1530,
      extraHelpNotifications: async () => [extraNotice(AT_1530)]
    });
    await worker.stop.runOnce();
    assert.equal(worker.calls.length, 0, 'logout revokes the enrolling session');
  }

  {
    const ctx = await startApp(t);
    const student = await register(ctx, { username: 'student.extra.membership' });
    const teacher = await register(ctx, { username: 'teacher.extra.owner', role: 'teacher' });
    const classId = seedClass(ctx, { teacherId: teacher.user.id });
    joinClass(ctx, classId, student.user.id, 'approved');
    await setExtraHelpPreferences(ctx, student);
    await enroll(ctx, student);

    let noticeNumber = 1;
    const source = async (store, user) => {
      const membership = store.get('memberships', `${classId}:${user.id}`);
      if (membership?.status !== 'approved') return [];
      return [extraNotice(AT_1530, { id: `membership-notice-${noticeNumber}` })];
    };
    const worker = startWorker(t, ctx, { at: AT_1530, extraHelpNotifications: source });
    await worker.stop.runOnce();
    assert.equal(worker.calls.length, 1);

    ctx.app.store.delete('memberships', `${classId}:${student.user.id}`);
    noticeNumber = 2;
    await worker.stop.runOnce();
    assert.equal(worker.calls.length, 1, 'revoked membership yields no new extra-help alert');

    const stored = ctx.app.store.get('users', student.user.id);
    ctx.app.store.put('users', { ...stored, role: 'parent' });
    noticeNumber = 3;
    await worker.stop.runOnce();
    assert.equal(worker.calls.length, 1, 'a role change to parent stops extra-help delivery');
  }
});

test('extra-help rechecks the source and preferences immediately before each send', async (t) => {
  {
    const ctx = await startApp(t);
    const student = await register(ctx, { username: 'student.extra.recheck1' });
    await setExtraHelpPreferences(ctx, student);
    await enroll(ctx, student);
    let calls = 0;
    const source = async () => {
      calls += 1;
      return calls === 1 ? [extraNotice(AT_1530)] : [];
    };
    const worker = startWorker(t, ctx, { at: AT_1530, extraHelpNotifications: source });
    await worker.stop.runOnce();
    assert.ok(calls >= 2, 'the source is consulted again before the network send');
    assert.equal(worker.calls.length, 0, 'a notice that disappeared is not sent');
    assert.equal(ctx.app.store.list('pushDeliveries').length, 0);
  }

  {
    const ctx = await startApp(t);
    const student = await register(ctx, { username: 'student.extra.recheck2' });
    await setExtraHelpPreferences(ctx, student);
    await enroll(ctx, student);
    const source = async (store, user) => {
      const current = store.get('pushPreferences', user.id);
      store.put('pushPreferences', { ...current, extraHelp: false });
      return [extraNotice(AT_1530)];
    };
    const worker = startWorker(t, ctx, { at: AT_1530, extraHelpNotifications: source });
    await worker.stop.runOnce();
    assert.equal(worker.calls.length, 0, 'opting out during the tick stops the send');
    assert.equal(ctx.app.store.list('pushDeliveries').length, 0);
  }
});

test('extra-help rescheduling produces a new version claim without resending the old notice', async (t) => {
  const ctx = await startApp(t);
  const student = await register(ctx, { username: 'student.extra.version' });
  await setExtraHelpPreferences(ctx, student);
  await enroll(ctx, student);

  let version = 1;
  const source = async () => [extraNotice(AT_1530, {
    id: `reminder:session-private-1:v${version}`,
    kind: 'reminder',
    expiresAt: new Date(AT_1530.getTime() + 30 * 60_000).toISOString()
  })];
  const worker = startWorker(t, ctx, { at: AT_1530, extraHelpNotifications: source });
  await worker.stop.runOnce();
  assert.equal(worker.calls.length, 1);
  const firstTag = payloadOf(worker.calls[0]).tag;

  await worker.stop.runOnce();
  assert.equal(worker.calls.length, 1, 'the same reminder version is deduped');

  version = 2;
  await worker.stop.runOnce();
  assert.equal(worker.calls.length, 2, 'the rescheduled version is a distinct notice');
  assert.notEqual(payloadOf(worker.calls[1]).tag, firstTag);
  assert.equal(ctx.app.store.list('pushDeliveries').length, 2);
});

test('extra-help send work is bounded and ambiguous or rejected sends are not retried', async (t) => {
  {
    const ctx = await startApp(t);
    const student = await register(ctx, { username: 'student.extra.bound' });
    await setExtraHelpPreferences(ctx, student);
    await enroll(ctx, student);
    const notices = [1, 2, 3].map((number) => extraNotice(AT_1530, {
      id: `bounded-notice-${number}`
    }));
    const worker = startWorker(t, ctx, {
      at: AT_1530,
      maxExtraHelpSendsPerTick: 1,
      extraHelpNotifications: async () => notices
    });
    await worker.stop.runOnce();
    assert.equal(worker.calls.length, 1);
    await worker.stop.runOnce();
    assert.equal(worker.calls.length, 2, 'the remaining notice waits for a later tick');
  }

  {
    const ctx = await startApp(t);
    const student = await register(ctx, { username: 'student.extra.ambiguous' });
    await setExtraHelpPreferences(ctx, student);
    await enroll(ctx, student);
    let calls = 0;
    const worker = startWorker(t, ctx, {
      at: AT_1530,
      sendTimeoutMs: 25,
      extraHelpNotifications: async () => [extraNotice(AT_1530)],
      transport: async () => {
        calls += 1;
        return new Promise(() => {});
      }
    });
    const started = Date.now();
    await worker.stop.runOnce();
    assert.ok(Date.now() - started < 1000);
    assert.equal(calls, 1);
    const claim = ctx.app.store.list('pushDeliveries')[0];
    assert.equal(claim.status, 'failed-ambiguous');
    await worker.stop.runOnce();
    assert.equal(calls, 1, 'ambiguous extra-help sends are never retried');
    assert.equal(ctx.app.store.list('pushSubscriptions').length, 1);
  }

  {
    const ctx = await startApp(t);
    const student = await register(ctx, { username: 'student.extra.gone' });
    await setExtraHelpPreferences(ctx, student);
    await enroll(ctx, student);
    const worker = startWorker(t, ctx, {
      at: AT_1530,
      extraHelpNotifications: async () => [extraNotice(AT_1530)],
      transport: async () => {
        throw Object.assign(new Error('synthetic unsubscribed'), { statusCode: 410 });
      }
    });
    await worker.stop.runOnce();
    assert.equal(worker.calls.length, 0);
    assert.equal(ctx.app.store.list('pushSubscriptions').length, 0);
    assert.equal(ctx.app.store.list('pushDeliveries').length, 0);
    await worker.stop.runOnce();
  }
});

test('the digest window follows America/New_York across a DST change', async (t) => {
  const ctx = await startApp(t);
  const student = await register(ctx, { username: 'student.dst' });
  await setPreferences(ctx, student, {
    enabled: true, homework: false, study: true, time: '07:00'
  });
  await enroll(ctx, student);

  // 2026-03-08 is the US spring-forward date: 11:00Z is 07:00 EDT, not 06:00.
  const worker = startWorker(t, ctx, { at: new Date('2026-03-08T11:00:00.000Z') });
  await worker.stop.runOnce();
  assert.equal(worker.calls.length, 1);
  assert.equal(ctx.app.store.list('pushDeliveries')[0].date, '2026-03-08');
});

// ------------------------------------------------------ session / re-enroll

test('logout and session expiry stop delivery until the browser re-enrolls', async (t) => {
  {
    const ctx = await startApp(t);
    const student = await register(ctx, { username: 'student.logout' });
    await setPreferences(ctx, student, {
      enabled: true, homework: false, study: true, time: '07:00'
    });
    await enroll(ctx, student);
    const logout = await client(ctx, student)('POST', '/api/auth/logout');
    assert.equal(logout.status, 200);
    const worker = startWorker(t, ctx);
    await worker.stop.runOnce();
    assert.equal(worker.calls.length, 0);
  }

  {
    const ctx = await startApp(t);
    const student = await register(ctx, { username: 'student.expiry' });
    await setPreferences(ctx, student, {
      enabled: true, homework: false, study: true, time: '07:00'
    });
    await enroll(ctx, student);
    const subscription = ctx.app.store.list('pushSubscriptions')[0];
    const session = ctx.app.store.get('sessions', subscription.sessionId);
    ctx.app.store.put('sessions', {
      ...session, expiresAt: new Date('2026-12-04T11:59:59.000Z').toISOString()
    });
    const worker = startWorker(t, ctx);
    await worker.stop.runOnce();
    assert.equal(worker.calls.length, 0);
  }
});

test('same-browser re-enrollment by another user gets fresh preferences and a fresh dedupe day', async (t) => {
  const ctx = await startApp(t);
  const first = await register(ctx, { username: 'student.first' });
  seedPersonalHomework(ctx.app.store, first.user.id, {
    id: 'first-private', title: 'First User Private Work', dueDate: TOMORROW
  });
  seedPersonalHomework(ctx.app.store, first.user.id, {
    id: 'first-private-2', title: 'First User Private Work 2', dueDate: TOMORROW
  });
  await setPreferences(ctx, first, {
    enabled: true, homework: true, study: false, time: '07:00'
  });
  await enroll(ctx, first, APPLE);
  const firstWorker = startWorker(t, ctx);
  await firstWorker.stop.runOnce();
  assert.equal(firstWorker.calls.length, 1);
  assert.equal(payloadOf(firstWorker.calls[0]).kind, 'homework');
  const firstAttention = await getAttention(ctx, first);
  assert.equal(firstAttention.dueTomorrow.count, 2);

  assert.equal((await client(ctx, first)('POST', '/api/auth/logout')).status, 200);

  const second = await register(ctx, { username: 'student.second' });
  await setPreferences(ctx, second, {
    enabled: true, homework: false, study: true, time: '07:00'
  });
  await enroll(ctx, second, APPLE);

  const subscriptions = ctx.app.store.list('pushSubscriptions');
  assert.equal(subscriptions.length, 1);
  assert.equal(subscriptions[0].userId, second.user.id);
  assert.notEqual(subscriptions[0].sessionId, sessionIdFrom(first.cookie));

  const secondWorker = startWorker(t, ctx);
  await secondWorker.stop.runOnce();
  assert.equal(secondWorker.calls.length, 1);
  const payload = payloadOf(secondWorker.calls[0]);
  assert.equal(payload.kind, 'study');
  assert.match(payload.body, /study time/i);
  assert.doesNotMatch(payload.body, /First User Private Work/i);
  assert.ok(!secondWorker.calls[0].payload.includes('First User Private Work'));

  // Old deliveries belong to the deleted subscription and were purged.
  const deliveries = ctx.app.store.list('pushDeliveries');
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].userId, second.user.id);
});

// ---------------------------------------------------------- failures/limits

test('403 and 410 push responses remove the device and stop future attempts', async (t) => {
  for (const statusCode of [403, 410]) {
    const ctx = await startApp(t);
    const student = await register(ctx, { username: `student.gone${statusCode}` });
    await setPreferences(ctx, student, {
      enabled: true, homework: false, study: true, time: '07:00'
    });
    await enroll(ctx, student);
    let calls = 0;
    const worker = startWorker(t, ctx, {
      transport: async () => {
        calls += 1;
        throw Object.assign(new Error('synthetic push rejection'), { statusCode });
      }
    });
    await worker.stop.runOnce();
    assert.equal(calls, 1);
    assert.equal(ctx.app.store.list('pushSubscriptions').length, 0, String(statusCode));
    assert.equal(ctx.app.store.list('pushDeliveries').length, 0, String(statusCode));
    await worker.stop.runOnce();
    assert.equal(calls, 1);
    assert.ok(!JSON.stringify(worker.logs).includes(APPLE));
  }
});

test('non-410 failures are recorded once, retain the device, and are retried only on a later day', async (t) => {
  const ctx = await startApp(t);
  const student = await register(ctx, { username: 'student.failed' });
  await setPreferences(ctx, student, {
    enabled: true, homework: false, study: true, time: '07:00'
  });
  await enroll(ctx, student);

  let calls = 0;
  const failing = startWorker(t, ctx, {
    transport: async () => {
      calls += 1;
      throw Object.assign(new Error('synthetic 500'), { statusCode: 500 });
    }
  });
  await failing.stop.runOnce();
  assert.equal(calls, 1);
  assert.equal(ctx.app.store.list('pushSubscriptions').length, 1);
  const firstDelivery = ctx.app.store.list('pushDeliveries')[0];
  assert.equal(firstDelivery.status, 'failed');
  assert.equal(firstDelivery.date, TODAY);

  await failing.stop.runOnce();
  assert.equal(calls, 1, 'same-day failure is never retried');

  const nextDay = startWorker(t, ctx, { at: AT_NEXT_DAY });
  await nextDay.stop.runOnce();
  assert.equal(nextDay.calls.length, 1, 'a later day is a new digest');
});

test('worker bounds an unresolved send and treats it as ambiguous without retry', async (t) => {
  const ctx = await startApp(t);
  const student = await register(ctx, { username: 'student.timeout' });
  await setPreferences(ctx, student, {
    enabled: true, homework: false, study: true, time: '07:00'
  });
  await enroll(ctx, student);

  let calls = 0;
  const worker = startWorker(t, ctx, {
    sendTimeoutMs: 25,
    transport: async () => {
      calls += 1;
      return new Promise(() => {});
    }
  });
  const started = Date.now();
  await worker.stop.runOnce();
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 1000, `send must be bounded, took ${elapsed}ms`);
  assert.equal(calls, 1);
  const delivery = ctx.app.store.list('pushDeliveries')[0];
  assert.equal(delivery.status, 'failed-ambiguous');

  await worker.stop.runOnce();
  assert.equal(calls, 1, 'ambiguous sends are never retried the same day');
  assert.equal(ctx.app.store.list('pushSubscriptions').length, 1);
});

test('stored endpoints are revalidated before every send and tampered rows never become SSRF', async (t) => {
  const ctx = await startApp(t);
  const student = await register(ctx, { username: 'student.tampered' });
  await setPreferences(ctx, student, {
    enabled: true, homework: false, study: true, time: '07:00'
  });
  await enroll(ctx, student);
  const subscription = ctx.app.store.list('pushSubscriptions')[0];
  ctx.app.store.put('pushSubscriptions', {
    ...subscription,
    endpoint: 'https://127.0.0.1/private-push-target'
  });

  let calls = 0;
  const worker = startWorker(t, ctx, {
    transport: async () => {
      calls += 1;
      return { statusCode: 201 };
    }
  });
  await worker.stop.runOnce();
  assert.equal(calls, 0);
  assert.equal(ctx.app.store.list('pushSubscriptions').length, 0);
  assert.ok(!JSON.stringify(worker.logs).includes('127.0.0.1'));
});

test('stop and drain cover an in-flight extra-help send on the same worker', async (t) => {
  const ctx = await startApp(t);
  const student = await register(ctx, { username: 'student.extra.drain' });
  await setExtraHelpPreferences(ctx, student);
  await enroll(ctx, student);

  let release;
  let calls = 0;
  const worker = startWorker(t, ctx, {
    at: AT_1530,
    sendTimeoutMs: 5000,
    stopTimeoutMs: 2000,
    extraHelpNotifications: async () => [extraNotice(AT_1530)],
    transport: async () => {
      calls += 1;
      return new Promise((resolve) => { release = () => resolve({ statusCode: 201 }); });
    }
  });

  const tick = worker.stop.runOnce();
  for (let attempt = 0; attempt < 100 && calls === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(calls, 1, 'extra-help send is in flight before stop');

  let drained = false;
  const stopping = worker.stop();
  stopping.then(() => { drained = true; });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(drained, false, 'stop waits for the extra-help send');
  assert.equal(worker.stop.status().extraHelp.sent, 0);

  release();
  const summary = await tick;
  await stopping;
  assert.equal(summary.extraHelp.sent, 1);
  assert.equal(summary.sent, 1);
  assert.equal(worker.stop.status().extraHelp.sent, 1);
});

test('real extra-help domain export is consumed when the module is present', async (t) => {
  const moduleUrl = new URL('./extra-help.mjs', import.meta.url);
  if (!existsSync(moduleUrl)) {
    t.skip('server/extra-help.mjs is not present in this checkout yet');
    return;
  }
  const domain = await import(moduleUrl.href);
  assert.equal(typeof domain.extraHelpNotifications, 'function');
  assert.equal(typeof domain.publish, 'function', 'the domain publish helper is available for a real notice');

  const ctx = await startApp(t);
  const student = await register(ctx, { username: 'student.extra.domain' });
  const teacher = await register(ctx, {
    username: 'teacher.extra.domain', role: 'teacher'
  });
  for (const session of [student, teacher]) {
    const stored = ctx.app.store.get('users', session.user.id);
    ctx.app.store.put('users', { ...stored, verified: true });
  }
  const classId = seedClass(ctx, {
    teacherId: teacher.user.id,
    title: 'Private Biology Section',
    campus: 'rdhs'
  });
  joinClass(ctx, classId, student.user.id, 'approved');
  ctx.app.store.put('extraHelpFollows', {
    id: `${classId}:${student.user.id}`,
    classId,
    userId: student.user.id,
    following: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });

  const classroom = ctx.app.store.get('classes', classId);
  const teacherRecord = ctx.app.store.get('users', teacher.user.id);
  const published = domain.publish(ctx.app.store, teacherRecord, classroom, {
    title: 'Private Chemistry Review',
    date: TOMORROW,
    startTime: '15:30',
    endTime: '16:30',
    location: 'Room 204',
    note: 'Bring the private review packet.'
  });
  assert.ok(published?.item?.id);

  const at = new Date(Date.now() + 2000);
  const studentRecord = ctx.app.store.get('users', student.user.id);
  const notices = await domain.extraHelpNotifications(ctx.app.store, studentRecord, at);
  assert.ok(Array.isArray(notices));
  const notice = notices.find((entry) => entry.sessionId === published.item.id);
  assert.ok(notice, 'the real domain adapter returns the published notice to a follower');
  assert.equal(notice.kind, 'published');
  assert.match(notice.text, /Private Chemistry Review|Private Biology Section|Room 204/);

  await setExtraHelpPreferences(ctx, student);
  await enroll(ctx, student);
  const localHour = Number(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23'
  }).format(at));
  const worker = startWorker(t, ctx, { at });
  await worker.stop.runOnce();

  if (localHour < 7 || localHour > 21) {
    assert.equal(worker.calls.length, 0, 'outside the daytime window the real source is not sent');
    return;
  }
  assert.equal(worker.calls.length, 1, 'the real domain notice becomes one generic device alert');
  const payload = payloadOf(worker.calls[0]);
  assert.equal(payload.title, 'Extra help update');
  assert.equal(payload.body, 'Open ClassAmigo for details.');
  const serialized = JSON.stringify(payload);
  for (const secret of [
    'Private Chemistry Review', 'Private Biology Section', 'Room 204',
    'Private Student Name', 'student.extra.domain'
  ]) {
    assert.ok(!serialized.includes(secret), `payload leaked ${secret}`);
  }
  assert.ok(!('sessionId' in payload));
  assert.ok(!('classId' in payload));
  assert.ok(!('text' in payload));
});

test('private endpoint and key material never appears in logs', async (t) => {
  const ctx = await startApp(t);
  const student = await register(ctx, { username: 'student.logs' });
  await setPreferences(ctx, student, {
    enabled: true, homework: false, study: true, time: '07:00'
  });
  const secretEndpoint = 'https://web.push.apple.com/wpush/v2/super-secret-device-token';
  await enroll(ctx, student, secretEndpoint);
  const worker = startWorker(t, ctx, {
    transport: async () => {
      throw Object.assign(new Error(`failed for ${secretEndpoint} ${P256DH} ${AUTH}`), { statusCode: 500 });
    }
  });
  await worker.stop.runOnce();
  const logged = JSON.stringify(worker.logs);
  assert.ok(!logged.includes(secretEndpoint));
  assert.ok(!logged.includes('super-secret-device-token'));
  assert.ok(!logged.includes(P256DH));
  assert.ok(!logged.includes(AUTH));
});
