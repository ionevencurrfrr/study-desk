// Integration contract for the optional Web Push channel in the real app.
// These tests use real HTTP, real SQLite and a synthetic push transport only;
// they never contact Apple, FCM, Mozilla, APNs, a phone or any operator key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createECDH, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import * as webpush from 'web-push';
import { createCommunityApp } from './app.mjs';
import { createApp } from './core.mjs';
import { startPushWorker } from './push.mjs';
import { resolveBrand } from './brand.mjs';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
const PASSWORD = 'correct horse battery staple';
const VAPID_SUBJECT = 'mailto:operator@example.invalid';
const APPLE = 'https://web.push.apple.com/wpush/v2/integration-token';

function blankPush() {
  // Supplying the three option names (even blank) disables environment
  // fallback, so the test cannot accidentally pick up a developer's keys.
  return { publicKey: '', privateKey: '', subject: '' };
}

async function startApp(t, options = {}) {
  const app = createCommunityApp({
    dbPath: ':memory:',
    staticDir: PUBLIC_DIR,
    ...options
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(() => app.close());
  return { app, base };
}

async function call(base, path, { method = 'GET', body, headers = {}, cookie, csrf } = {}) {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const response = await fetch(base + path, {
    method,
    headers: {
      origin: base,
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
      ...(cookie ? { cookie } : {}),
      ...(csrf ? { 'x-csrf-token': csrf } : {}),
      ...headers
    },
    body: payload
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
  return { status: response.status, headers: response.headers, json, text };
}

function sessionCookie(response) {
  return (response.headers.getSetCookie?.() ?? [])
    .map((value) => value.split(';')[0])
    .filter((value) => value.startsWith('sd_session='))
    .join('; ');
}

async function register(base, overrides = {}) {
  const response = await call(base, '/api/auth/register', {
    method: 'POST',
    body: {
      username: 'student.integration',
      displayName: 'Integration Student',
      password: PASSWORD,
      role: 'student',
      campus: 'rdhs',
      ageBand: '18+',
      ...overrides
    }
  });
  assert.equal(response.status, 200, response.text);
  return {
    response,
    cookie: sessionCookie(response),
    csrf: response.json.csrfToken,
    user: response.json.user
  };
}

function subscriptionBody() {
  const curve = createECDH('prime256v1');
  curve.generateKeys();
  return {
    endpoint: APPLE,
    expirationTime: null,
    keys: {
      p256dh: curve.getPublicKey().toString('base64url'),
      auth: randomBytes(16).toString('base64url')
    }
  };
}

test('community app mounts push routes and reports installed optional push separately from delivery', async (t) => {
  const { base } = await startApp(t, { push: blankPush() });

  const config = await call(base, '/api/config');
  assert.equal(config.status, 200);
  const brand = resolveBrand({});
  assert.equal(config.json.name, 'ClassAmigo');
  assert.equal(config.json.community, brand.schoolName ?? 'ClassAmigo', 'legacy UI contract stays a string');
  assert.equal(config.json.district, brand.schoolFullName ?? null);
  assert.equal(config.json.brand, brand.schoolFullName ? `ClassAmigo · ${brand.schoolFullName}` : 'ClassAmigo');
  assert.deepEqual(config.json.capabilities, {
    ai: false,
    externalReminders: false,
    push: true,
    pushConfigured: false
  });

  const pushConfig = await call(base, '/api/push/config');
  assert.equal(pushConfig.status, 200, 'push config must not be a 404');
  assert.equal(pushConfig.json.configured, false);
  assert.equal(pushConfig.json.publicKey, null);
  assert.match(pushConfig.json.notice, /not configured/i);

  assert.equal((await call(base, '/api/push/preferences')).status, 401);
  assert.equal((await call(base, '/api/push/attention')).status, 401);
  assert.equal((await call(base, '/api/push/not-a-route')).status, 404);
});

test('bare core still exposes the legacy capability object', async () => {
  const app = createApp({ dbPath: ':memory:' });
  try {
    const server = app.server;
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    const config = await call(base, '/api/config');
    assert.deepEqual(config.json.capabilities, { ai: false, externalReminders: false });
    assert.equal(config.json.district, resolveBrand({}).schoolFullName ?? null);
  } finally {
    await app.close();
  }
});

test('manifest is served with the web app manifest media type', async (t) => {
  const { base } = await startApp(t, { push: blankPush() });
  const response = await fetch(base + '/manifest.webmanifest');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/manifest+json');
  const manifest = await response.json();
  assert.equal(manifest.name, 'ClassAmigo');
});

test('push defaults, session auth and CSRF work through the real HTTP surface', async (t) => {
  const { base } = await startApp(t, { push: blankPush() });
  const student = await register(base);

  const defaults = await call(base, '/api/push/preferences', { cookie: student.cookie });
  assert.equal(defaults.status, 200);
  assert.deepEqual(defaults.json.item, {
    enabled: false,
    homework: false,
    overdue: false,
    study: false,
    extraHelp: false,
    time: '19:00',
    timezone: 'America/New_York'
  });

  const noCsrf = await call(base, '/api/push/preferences', {
    method: 'PATCH',
    cookie: student.cookie,
    body: { enabled: true }
  });
  assert.equal(noCsrf.status, 403);

  const patched = await call(base, '/api/push/preferences', {
    method: 'PATCH',
    cookie: student.cookie,
    csrf: student.csrf,
    body: { enabled: true, homework: true, overdue: true }
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.item.enabled, true);
  assert.equal(patched.json.item.homework, true);
  assert.equal(patched.json.item.overdue, true);
  const invalidTime = await call(base, '/api/push/preferences', {
    method: 'PATCH',
    cookie: student.cookie,
    csrf: student.csrf,
    body: { time: '06:59' }
  });
  assert.equal(invalidTime.status, 400);

  const attention = await call(base, '/api/push/attention', { cookie: student.cookie });
  assert.equal(attention.status, 200);
  assert.equal(attention.json.item.overdue.count, 0);
  assert.equal(attention.json.item.dueTomorrow.count, 0);

  const anonymous = await call(base, '/api/push/subscriptions', {
    method: 'POST',
    body: subscriptionBody()
  });
  assert.equal(anonymous.status, 401);

  const noCsrfEnrollment = await call(base, '/api/push/subscriptions', {
    method: 'POST',
    cookie: student.cookie,
    body: subscriptionBody()
  });
  assert.equal(noCsrfEnrollment.status, 403);

  const unconfiguredEnrollment = await call(base, '/api/push/subscriptions', {
    method: 'POST',
    cookie: student.cookie,
    csrf: student.csrf,
    body: subscriptionBody()
  });
  assert.equal(unconfiguredEnrollment.status, 409);
  assert.match(unconfiguredEnrollment.json.error, /not configured/i);
});

test('capabilities report configured delivery only when valid VAPID keys are wired', async (t) => {
  const keys = webpush.generateVAPIDKeys();
  const { base } = await startApp(t, {
    push: { ...keys, subject: VAPID_SUBJECT }
  });

  const config = await call(base, '/api/config');
  assert.equal(config.json.capabilities.push, true);
  assert.equal(config.json.capabilities.pushConfigured, true);

  const pushConfig = await call(base, '/api/push/config');
  assert.equal(pushConfig.json.configured, true);
  assert.equal(pushConfig.json.publicKey, keys.publicKey);
  assert.doesNotMatch(pushConfig.text, new RegExp(keys.privateKey));
});

test('no VAPID keys means the worker performs no delivery and reports so honestly', async (t) => {
  const { app } = await startApp(t, { push: blankPush() });
  let calls = 0;
  const stop = startPushWorker(app.store, {
    ...blankPush(),
    sendNotification: async () => {
      calls += 1;
      return { statusCode: 201 };
    },
    intervalMs: 0,
    runOnStart: false,
    logger: { warn() {} }
  });
  t.after(() => stop());

  const summary = await stop.runOnce();
  assert.equal(summary.configured, false);
  assert.equal(summary.sent, 0);
  assert.equal(stop.status().configured, false);
  assert.equal(calls, 0, 'no transport call without configured delivery');
});

test('stop() returns a bounded drain that waits for an in-flight digest tick', async (t) => {
  const keys = webpush.generateVAPIDKeys();
  const { app, base } = await startApp(t, {
    push: { ...keys, subject: VAPID_SUBJECT }
  });
  const student = await register(base);
  const enrollment = await call(base, '/api/push/subscriptions', {
    method: 'POST',
    cookie: student.cookie,
    csrf: student.csrf,
    body: subscriptionBody()
  });
  assert.equal(enrollment.status, 200, enrollment.text);
  const preferences = await call(base, '/api/push/preferences', {
    method: 'PATCH',
    cookie: student.cookie,
    csrf: student.csrf,
    body: { enabled: true, study: true, time: '18:00' }
  });
  assert.equal(preferences.status, 200);

  let release;
  const calls = [];
  const stop = startPushWorker(app.store, {
    ...keys,
    subject: VAPID_SUBJECT,
    sendNotification: (subscription, payload) => {
      calls.push(payload);
      return new Promise((resolve) => { release = () => resolve({ statusCode: 201 }); });
    },
    now: () => new Date('2026-12-04T23:00:00.000Z'),
    intervalMs: 0,
    runOnStart: false,
    sendTimeoutMs: 5000,
    stopTimeoutMs: 2000,
    logger: { warn() {} }
  });

  const tick = stop.runOnce();
  for (let attempt = 0; attempt < 100 && calls.length === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(calls.length, 1, 'digest is in flight before stop');

  let drained = false;
  const stopping = stop();
  assert.equal(typeof stopping?.then, 'function', 'stop must expose its drain promise');
  stopping.then(() => { drained = true; });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(drained, false, 'stop waits while a send is still running');
  assert.equal(stop.status().sent, 0);

  release();
  const summary = await tick;
  await stopping;
  assert.equal(summary.sent, 1, 'the pending delivery completed before shutdown');
  assert.equal(stop.status().sent, 1);
});

test('stop() is bounded when an in-flight send never settles', async (t) => {
  const keys = webpush.generateVAPIDKeys();
  const { app, base } = await startApp(t, {
    push: { ...keys, subject: VAPID_SUBJECT }
  });
  const student = await register(base);
  const enrollment = await call(base, '/api/push/subscriptions', {
    method: 'POST',
    cookie: student.cookie,
    csrf: student.csrf,
    body: subscriptionBody()
  });
  assert.equal(enrollment.status, 200, enrollment.text);
  await call(base, '/api/push/preferences', {
    method: 'PATCH',
    cookie: student.cookie,
    csrf: student.csrf,
    body: { enabled: true, study: true, time: '18:00' }
  });

  let release;
  let calls = 0;
  const stop = startPushWorker(app.store, {
    ...keys,
    subject: VAPID_SUBJECT,
    sendNotification: () => {
      calls += 1;
      return new Promise((resolve) => { release = () => resolve({ statusCode: 201 }); });
    },
    now: () => new Date('2026-12-04T23:00:00.000Z'),
    intervalMs: 0,
    runOnStart: false,
    sendTimeoutMs: 5000,
    stopTimeoutMs: 60,
    logger: { warn() {} }
  });

  const tick = stop.runOnce();
  for (let attempt = 0; attempt < 100 && calls === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(calls, 1);
  const startedAt = Date.now();
  await stop();
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed >= 40, `drain waited at least the stop bound (${elapsed} ms)`);
  assert.ok(elapsed < 1000, `drain stayed bounded (${elapsed} ms)`);

  // Let the abandoned tick settle before the test closes SQLite.
  release();
  await tick;
});
