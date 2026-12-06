// Core server tests. Real HTTP + real SQLite; no mocks of the layers under test.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { id, now, fail, str, oneOf, publicUser } from './utils.mjs';
import { createApp, createUser } from './core.mjs';

// ---------------------------------------------------------------- utilities

test('id returns a UUID and now an ISO timestamp', () => {
  assert.match(id(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const stamp = now();
  assert.equal(new Date(stamp).toISOString(), stamp);
});

test('str trims text, enforces required and max length', () => {
  assert.equal(str('  hello  '), 'hello');
  assert.equal(str('', 200, false), '');
  assert.equal(str(undefined, 200, false), '');
  assert.equal(str(123, 200, false), '');
  assert.throws(() => str('   '), (error) => error.status === 400);
  assert.throws(() => str('abcdef', 5), (error) => error.status === 400);
  assert.throws(() => str(null), (error) => error.status === 400);
});

test('oneOf accepts listed values and rejects anything else', () => {
  assert.equal(oneOf('rdhs', ['rdhs', 'rdms']), 'rdhs');
  assert.throws(() => oneOf('elsewhere', ['rdhs', 'rdms']), (error) => error.status === 400);
});

test('fail carries an HTTP status and public message', () => {
  const error = fail(403, 'Nope.');
  assert.equal(error.status, 403);
  assert.equal(error.message, 'Nope.');
});

test('publicUser exposes only safe fields', () => {
  const user = {
    id: 'u1', username: 'ana', displayName: 'Ana', role: 'student', campus: 'rdhs',
    verified: false, leaderboardOptIn: true, createdAt: now(),
    passwordHash: 'secret', recoveryCodeHash: 'secret', ageBand: '13-17',
    guardianConsent: { declared: true }, approvalStatus: 'pending'
  };
  assert.deepEqual(publicUser(user), {
    id: 'u1', username: 'ana', displayName: 'Ana', role: 'student', campus: 'rdhs',
    verified: false, leaderboardOptIn: true
  });
  assert.equal(publicUser(null), null);
});

// ------------------------------------------------------------------ harness

const tempDirs = [];
function tempDb() {
  const dir = mkdtempSync(join(tmpdir(), 'study-desk-core-'));
  tempDirs.push(dir);
  return join(dir, 'community.sqlite');
}
process.on('exit', () => {
  for (const dir of tempDirs) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

function rawRequest(base, path, { method = 'GET', body, rawBody, headers = {} } = {}) {
  const url = new URL(path, base);
  const payload = rawBody !== undefined ? rawBody : (body === undefined ? null : JSON.stringify(body));
  const allHeaders = { origin: base, ...headers };
  if (payload !== null) {
    if (!('content-type' in allHeaders)) allHeaders['content-type'] = 'application/json';
    allHeaders['content-length'] = Buffer.byteLength(payload);
  }
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers: allHeaders, agent: false }, (res) => {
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
  const app = createApp({ dbPath: options.dbPath ?? tempDb(), ...options });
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

const REGISTER_BODY = {
  username: 'ana.lee', displayName: 'Ana Lee', password: 'correct horse 9',
  role: 'student', campus: 'rdhs', ageBand: '13-17', guardianConsent: true
};

async function register(ctx, overrides = {}) {
  const body = { ...REGISTER_BODY, ...overrides };
  const response = await rawRequest(ctx.base, '/api/auth/register', { method: 'POST', body });
  return { response, cookie: cookieFrom(response), csrf: response.json?.csrfToken, body };
}

async function login(ctx, username, password, extra = {}) {
  const response = await rawRequest(ctx.base, '/api/auth/login', {
    method: 'POST', body: { username, password }, ...extra
  });
  return { response, cookie: cookieFrom(response), csrf: response.json?.csrfToken };
}

// ------------------------------------------------------- server foundation

test('health and config are public, bounded and marked no-store', async (t) => {
  const ctx = await startApp(t);
  const health = await ctx.request('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.ok, true);
  assert.equal(health.headers['cache-control'], 'no-store');
  assert.equal(health.headers['x-content-type-options'], 'nosniff');

  const config = await ctx.request('/api/config');
  assert.equal(config.status, 200);
  assert.equal(config.json.name, 'ClassAmigo');
  assert.equal(config.json.branding.productName, 'ClassAmigo');
  assert.equal(config.json.community, config.json.branding.schoolName ?? 'ClassAmigo');
  assert.equal(config.json.unofficial, true);
  assert.deepEqual(config.json.capabilities, { ai: false, externalReminders: false });
  assert.equal(config.json.registrationOpen, true);
  assert.equal(config.json.passwordMinLength, 12);
  assert.deepEqual(config.json.roles, ['student', 'teacher', 'parent']);
  assert.deepEqual(config.json.campuses, ['rdhs', 'rdms']);
  assert.equal(config.json.guardianConsentRequiredForMinors, true);
  assert.equal(config.json.guardianConsentIsVerification, false);
  assert.equal(config.json.adminApprovalRequired, true);
  assert.equal(config.json.recoveryCodes, true);
  assert.ok(!JSON.stringify(config.json).includes('passwordHash'));
});

test('unknown hosts are rejected before routing', async (t) => {
  const ctx = await startApp(t);
  const response = await ctx.request('/api/health', { headers: { host: 'evil.example' } });
  assert.equal(response.status, 403);
  assert.deepEqual(response.json, { error: 'Unrecognized host.' });
});

test('domain routes require a session and public routes are opt-in', async (t) => {
  const ctx = await startApp(t, {
    register: [
      (router) => router.get('/api/demo', ({ user }) => ({ item: { id: user.id } })),
      (router) => router.public.get('/api/ping', () => ({ ok: true }))
    ]
  });
  const denied = await ctx.request('/api/demo');
  assert.equal(denied.status, 401);
  assert.deepEqual(denied.json, { error: 'Sign in required.' });

  const open = await ctx.request('/api/ping');
  assert.equal(open.status, 200);
  assert.deepEqual(open.json, { ok: true });

  const missing = await ctx.request('/api/nope');
  assert.equal(missing.status, 404);
  const wrongMethod = await ctx.request('/api/auth/login');
  assert.equal(wrongMethod.status, 405);
});

test('store persists JSON documents in real SQLite across reopen', async (t) => {
  const dbPath = tempDb();
  const first = await startApp(t, { dbPath });
  const saved = first.app.store.put('notes', { id: 'n1', title: 'Cells', tags: ['bio'] });
  assert.equal(saved.id, 'n1');
  assert.deepEqual(first.app.store.get('notes', 'n1'), { id: 'n1', title: 'Cells', tags: ['bio'] });
  assert.deepEqual(first.app.store.list('notes').map((note) => note.id), ['n1']);
  assert.equal(first.app.store.delete('notes', 'n1'), true);
  assert.equal(first.app.store.get('notes', 'n1'), null);
  assert.equal(first.app.store.delete('notes', 'n1'), false);

  first.app.store.put('notes', { id: 'n2', title: 'Kept' });
  await new Promise((resolve) => first.app.server.close(resolve));
  first.app.store.close();
  assert.ok(existsSync(dbPath), 'the database file exists on disk');

  const second = await startApp(t, { dbPath });
  assert.deepEqual(second.app.store.get('notes', 'n2'), { id: 'n2', title: 'Kept' });
  second.app.store.close();
});

test('static files serve the shell and /local falls back to index.html', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'study-desk-static-'));
  tempDirs.push(dir);
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>ClassAmigo</title>');
  writeFileSync(join(dir, 'app.js'), 'console.log("shell")');
  const ctx = await startApp(t, { staticDir: dir });

  const root = await ctx.request('/');
  assert.equal(root.status, 200);
  assert.match(root.text, /ClassAmigo/);
  assert.match(root.headers['content-type'], /text\/html/);

  const local = await ctx.request('/local');
  assert.equal(local.status, 200);
  assert.match(local.text, /ClassAmigo/);

  const localSlash = await ctx.request('/local/');
  assert.equal(localSlash.status, 200);
  assert.match(localSlash.text, /ClassAmigo/);

  const asset = await ctx.request('/app.js');
  assert.equal(asset.status, 200);
  assert.match(asset.headers['content-type'], /javascript/);

  const missingApi = await ctx.request('/api/does-not-exist');
  assert.equal(missingApi.status, 404);
  assert.deepEqual(missingApi.json, { error: 'Not found.' });
});

// ---------------------------------------------------------------- auth flows

function authed(ctx, path, { cookie, csrf, method = 'GET', body, headers = {} } = {}) {
  return ctx.request(path, {
    method,
    body,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(csrf ? { 'x-csrf-token': csrf } : {}),
      ...headers
    }
  });
}

test('register creates a pending student, session cookie and one-time recovery code', async (t) => {
  const ctx = await startApp(t);
  const { response, cookie, csrf } = await register(ctx, { role: 'teacher' });
  assert.equal(response.status, 200);
  assert.equal(response.json.user.username, 'ana.lee');
  assert.equal(response.json.user.role, 'teacher');
  assert.equal(response.json.user.verified, false, 'requested role never grants verification');
  assert.equal(response.json.user.campus, 'rdhs');
  assert.equal(response.json.user.leaderboardOptIn, false);
  assert.match(response.json.recoveryCode, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  assert.equal(typeof csrf, 'string');
  assert.ok(csrf.length >= 32);
  assert.ok(!('passwordHash' in response.json.user));
  assert.ok(!JSON.stringify(response.json).includes('passwordHash'));

  const setCookie = response.headers['set-cookie'][0];
  assert.match(setCookie, /^sd_session=/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.doesNotMatch(setCookie, /Secure/);

  const stored = ctx.app.store.list('users')[0];
  assert.notEqual(stored.passwordHash, 'correct horse 9');
  assert.match(stored.passwordHash, /^scrypt\$/);
  assert.match(stored.recoveryCodeHash, /^[a-f0-9]{64}$/);
  assert.equal(stored.verified, false);
  assert.equal(stored.approvalStatus, 'pending');
  assert.deepEqual(stored.guardianConsent.verification, 'not-verified');
  assert.ok(ctx.app.store.list('audit').some((entry) => entry.action === 'register'));

  const me = await authed(ctx, '/api/auth/me', { cookie });
  assert.equal(me.status, 200);
  assert.equal(me.json.user.id, response.json.user.id);
  assert.equal(me.json.csrfToken, csrf);
});

test('me PATCH updates safe profile fields only with a matching CSRF token', async (t) => {
  const ctx = await startApp(t);
  const { cookie, csrf } = await register(ctx);

  const noToken = await authed(ctx, '/api/me', {
    cookie, method: 'PATCH', body: { displayName: 'Ana B. Lee' }
  });
  assert.equal(noToken.status, 403);
  assert.deepEqual(noToken.json, { error: 'Invalid CSRF token.' });

  const wrongToken = await authed(ctx, '/api/me', {
    cookie, csrf: 'wrong', method: 'PATCH', body: { displayName: 'Ana B. Lee' }
  });
  assert.equal(wrongToken.status, 403);

  const crossOrigin = await authed(ctx, '/api/me', {
    cookie, csrf, method: 'PATCH', body: { displayName: 'Ana B. Lee' },
    headers: { origin: 'https://evil.example' }
  });
  assert.equal(crossOrigin.status, 403);
  assert.deepEqual(crossOrigin.json, { error: 'Cross-origin request rejected.' });

  const updated = await authed(ctx, '/api/me', {
    cookie, csrf, method: 'PATCH',
    body: { displayName: '  Ana B. Lee  ', leaderboardOptIn: true, verified: true, role: 'admin' }
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.user.displayName, 'Ana B. Lee');
  assert.equal(updated.json.user.leaderboardOptIn, true);
  assert.equal(updated.json.user.verified, false, 'PATCH /api/me cannot self-verify');
  assert.equal(updated.json.user.role, 'student', 'PATCH /api/me cannot self-promote');
  assert.equal('passwordHash' in updated.json.user, false);

  const bad = await authed(ctx, '/api/me', {
    cookie, csrf, method: 'PATCH', body: { leaderboardOptIn: 'yes' }
  });
  assert.equal(bad.status, 400);
  const empty = await authed(ctx, '/api/me', { cookie, csrf, method: 'PATCH', body: {} });
  assert.equal(empty.status, 400);
});

test('signup blocks under-13, unconsented minors and public admin accounts', async (t) => {
  const ctx = await startApp(t);
  const under13 = await register(ctx, { username: 'kid.one', ageBand: 'under13' });
  assert.equal(under13.response.status, 403);
  assert.match(under13.response.json.error, /under 13/i);

  const noConsent = await register(ctx, { username: 'kid.two', guardianConsent: false });
  assert.equal(noConsent.response.status, 400);
  assert.match(noConsent.response.json.error, /not legal verification/i);

  const adult = await register(ctx, {
    username: 'adult.one', ageBand: '18+', guardianConsent: false
  });
  assert.equal(adult.response.status, 200);

  const admin = await register(ctx, { username: 'sneaky.admin', role: 'admin' });
  assert.equal(admin.response.status, 403);

  const badCampus = await register(ctx, { username: 'wrong.campus', campus: 'elsewhere' });
  assert.equal(badCampus.response.status, 400);
  const badRole = await register(ctx, { username: 'wrong.role', role: 'superuser' });
  assert.equal(badRole.response.status, 400);
  const shortPassword = await register(ctx, { username: 'short.pass', password: 'short' });
  assert.equal(shortPassword.response.status, 400);

  const duplicate = await register(ctx, { username: 'Adult.One' });
  assert.equal(duplicate.response.status, 409);
  assert.equal(ctx.app.store.list('users').length, 1);
  assert.ok(!ctx.app.store.list('users').some((user) => user.role === 'admin'));
});

test('signup ignores client-supplied verified and approval fields', async (t) => {
  const ctx = await startApp(t);
  const { response } = await register(ctx, {
    username: 'sneaky.verified', verified: true, approvalStatus: 'approved', role: 'parent'
  });
  assert.equal(response.status, 200);
  assert.equal(response.json.user.verified, false);
  assert.equal(response.json.user.role, 'parent');
  const stored = ctx.app.store.list('users')[0];
  assert.equal(stored.verified, false);
  assert.equal(stored.approvalStatus, 'pending');
});

test('signup is gated when registrationOpen is false', async (t) => {
  const ctx = await startApp(t, { registrationOpen: false });
  const config = await ctx.request('/api/config');
  assert.equal(config.json.registrationOpen, false);
  const { response } = await register(ctx);
  assert.equal(response.status, 403);
  assert.deepEqual(response.json, { error: 'Registration is closed.' });
  assert.equal(ctx.app.store.list('users').length, 0);
});

test('passwords keep leading and trailing spaces exactly', async (t) => {
  const ctx = await startApp(t);
  const password = '  spaced password  ';
  const created = await register(ctx, { username: 'spacey.pass', password, ageBand: '18+', guardianConsent: false });
  assert.equal(created.response.status, 200);
  const exact = await login(ctx, 'spacey.pass', password);
  assert.equal(exact.response.status, 200);
  const trimmed = await login(ctx, 'spacey.pass', password.trim());
  assert.equal(trimmed.response.status, 401);
});

test('login, session logout and bad credentials behave safely', async (t) => {
  const ctx = await startApp(t);
  await register(ctx);

  const wrong = await login(ctx, 'ana.lee', 'not the password');
  assert.equal(wrong.response.status, 401);
  assert.deepEqual(wrong.response.json, { error: 'Invalid username or password.' });

  const unknown = await login(ctx, 'nobody.here', 'not the password');
  assert.equal(unknown.response.status, 401);

  const good = await login(ctx, 'ANA.LEE', 'correct horse 9');
  assert.equal(good.response.status, 200);
  assert.equal(good.response.json.user.username, 'ana.lee');
  assert.equal(good.response.json.user.verified, false);
  assert.ok(good.cookie);

  const me = await authed(ctx, '/api/auth/me', { cookie: good.cookie });
  assert.equal(me.json.user.username, 'ana.lee');

  const logoutNoToken = await authed(ctx, '/api/auth/logout', {
    cookie: good.cookie, method: 'POST'
  });
  assert.equal(logoutNoToken.status, 403);

  const logout = await authed(ctx, '/api/auth/logout', {
    cookie: good.cookie, csrf: good.csrf, method: 'POST'
  });
  assert.equal(logout.status, 200);
  assert.match(logout.headers['set-cookie'][0], /Max-Age=0/);
  const after = await authed(ctx, '/api/auth/me', { cookie: good.cookie });
  assert.deepEqual(after.json, { user: null, csrfToken: null });
});

test('recovery code resets the password once and invalidates old sessions', async (t) => {
  const ctx = await startApp(t);
  const registered = await register(ctx);
  const code = registered.response.json.recoveryCode;

  const wrongCode = await ctx.request('/api/auth/recover', {
    method: 'POST',
    body: { username: 'ana.lee', recoveryCode: 'AAAAA-AAAAA', password: 'new password 1' }
  });
  assert.equal(wrongCode.status, 401);

  const recovered = await ctx.request('/api/auth/recover', {
    method: 'POST',
    body: { username: 'ana.lee', recoveryCode: code, password: 'new password 1' }
  });
  assert.equal(recovered.status, 200);
  assert.equal(recovered.json.user.id, registered.response.json.user.id);
  assert.ok(recovered.json.csrfToken);
  assert.equal(typeof recovered.json.recoveryCode, 'string', 'recovery issues replacement material');
  assert.notEqual(recovered.json.recoveryCode, code);

  const oldSession = await authed(ctx, '/api/auth/me', { cookie: registered.cookie });
  assert.equal(oldSession.json.user, null);
  const newSession = await authed(ctx, '/api/auth/me', { cookie: cookieFrom(recovered) });
  assert.equal(newSession.json.user.id, registered.response.json.user.id);

  const oldPassword = await login(ctx, 'ana.lee', 'correct horse 9');
  assert.equal(oldPassword.response.status, 401);
  const newPassword = await login(ctx, 'ana.lee', 'new password 1');
  assert.equal(newPassword.response.status, 200);

  const reused = await ctx.request('/api/auth/recover', {
    method: 'POST',
    body: { username: 'ana.lee', recoveryCode: code, password: 'third password 1' }
  });
  assert.equal(reused.status, 401);
});

test('admin can list safe users and approve pending accounts; students cannot', async (t) => {
  const ctx = await startApp(t);
  const student = await register(ctx, { username: 'pupil.one', displayName: 'Pupil One' });
  const studentId = student.response.json.user.id;
  const admin = createUser(ctx.app.store, {
    username: 'site.admin', displayName: 'Site Admin', password: 'admin password 1',
    role: 'admin', campus: 'rdms', verified: true, ageBand: '18+'
  });
  const adminLogin = await login(ctx, 'site.admin', 'admin password 1');
  assert.equal(adminLogin.response.status, 200);
  assert.equal(adminLogin.response.json.user.verified, true);
  assert.equal(adminLogin.response.json.user.role, 'admin');

  const forbidden = await authed(ctx, '/api/admin/users', {
    cookie: student.cookie
  });
  assert.equal(forbidden.status, 403);

  const list = await authed(ctx, '/api/admin/users', { cookie: adminLogin.cookie });
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.json.items));
  assert.equal(list.json.items.length, 2);
  assert.deepEqual(Object.keys(list.json.items[0]).sort(), [
    'campus', 'displayName', 'id', 'leaderboardOptIn', 'role', 'username', 'verified'
  ]);
  assert.ok(!JSON.stringify(list.json).includes('passwordHash'));
  assert.ok(!JSON.stringify(list.json).includes('recovery'));

  const denied = await authed(ctx, `/api/admin/users/${studentId}`, {
    cookie: student.cookie, csrf: student.csrf, method: 'PATCH', body: { verified: true }
  });
  assert.equal(denied.status, 403);

  const patched = await authed(ctx, `/api/admin/users/${studentId}`, {
    cookie: adminLogin.cookie, csrf: adminLogin.csrf, method: 'PATCH', body: { verified: true }
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.item.verified, true);
  assert.equal(patched.json.item.role, 'student', 'approval does not change the requested role');
  assert.equal(ctx.app.store.get('users', studentId).approvalStatus, 'approved');
  assert.equal(ctx.app.store.get('users', studentId).verifiedBy, admin.id);

  const selfDemote = await authed(ctx, `/api/admin/users/${admin.id}`, {
    cookie: adminLogin.cookie, csrf: adminLogin.csrf, method: 'PATCH', body: { verified: false }
  });
  assert.equal(selfDemote.status, 400);

  const badBody = await authed(ctx, `/api/admin/users/${studentId}`, {
    cookie: adminLogin.cookie, csrf: adminLogin.csrf, method: 'PATCH', body: { verified: 'yes' }
  });
  assert.equal(badBody.status, 400);
  const missing = await authed(ctx, '/api/admin/users/does-not-exist', {
    cookie: adminLogin.cookie, csrf: adminLogin.csrf, method: 'PATCH', body: { verified: true }
  });
  assert.equal(missing.status, 404);

  const verifiedMe = await authed(ctx, '/api/auth/me', { cookie: student.cookie });
  assert.equal(verifiedMe.json.user.verified, true);
});

test('login failures are rate limited', async (t) => {
  const ctx = await startApp(t);
  await register(ctx);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const response = await login(ctx, 'ana.lee', 'wrong password');
    assert.equal(response.response.status, 401);
  }
  const blocked = await login(ctx, 'ana.lee', 'correct horse 9');
  assert.equal(blocked.response.status, 429);
  assert.ok(blocked.response.headers['retry-after']);
  const audit = ctx.app.store.list('audit').filter((entry) => entry.action === 'login_failed');
  assert.equal(audit.length, 8);
  assert.ok(!JSON.stringify(audit).includes('wrong password'));
});

test('bounded JSON bodies and content types are enforced', async (t) => {
  const ctx = await startApp(t);
  const huge = await ctx.request('/api/auth/login', {
    method: 'POST', body: { username: 'ana.lee', password: 'x'.repeat(70 * 1024) }
  });
  assert.equal(huge.status, 413);

  const malformed = await ctx.request('/api/auth/login', {
    method: 'POST', rawBody: '{"username":'
  });
  assert.equal(malformed.status, 400);
  assert.deepEqual(malformed.json, { error: 'Body must be valid JSON.' });

  const required = await ctx.request('/api/auth/login', { method: 'POST', body: [] });
  assert.equal(required.status, 400);

  const textPlain = await ctx.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    rawBody: 'hi'
  });
  assert.equal(textPlain.status, 415);
});

test('cross-site browser requests are rejected before registration', async (t) => {
  const ctx = await startApp(t);
  const crossSite = await ctx.request('/api/auth/register', {
    method: 'POST',
    body: { ...REGISTER_BODY, username: 'cross.site' },
    headers: { 'sec-fetch-site': 'cross-site' }
  });
  assert.equal(crossSite.status, 403);
  assert.deepEqual(crossSite.json, { error: 'Cross-origin request rejected.' });

  const crossOrigin = await ctx.request('/api/auth/register', {
    method: 'POST',
    body: { ...REGISTER_BODY, username: 'cross.origin' },
    headers: { origin: 'https://evil.example' }
  });
  assert.equal(crossOrigin.status, 403);
  assert.equal(ctx.app.store.list('users').length, 0);
});

test('sessions survive a server restart against the same SQLite file', async (t) => {
  const dbPath = tempDb();
  const first = await startApp(t, { dbPath });
  const registered = await register(ctxOf(first));
  await new Promise((resolve) => first.app.server.close(resolve));
  first.app.store.close();

  const second = await startApp(t, { dbPath });
  const me = await authed(second, '/api/auth/me', { cookie: registered.cookie });
  assert.equal(me.status, 200);
  assert.equal(me.json.user.username, 'ana.lee');
  assert.equal(me.json.csrfToken, registered.csrf);

  function ctxOf(ctx) { return ctx; }
});

test('production without explicit hosts fails closed; registration stays gated and cookies are secure', () => {
  const script = `
    import { createApp } from './server/core.mjs';
    let blocked = false;
    try { createApp(); } catch (error) { blocked = /allowedHosts/.test(error.message); }
    let wildcardBlocked = false;
    try { createApp({ allowedHosts: ['*'] }); } catch { wildcardBlocked = true; }
    const app = createApp({ allowedHosts: ['127.0.0.1'], dbPath: ':memory:' });
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const port = app.server.address().port;
    const config = await fetch('http://127.0.0.1:' + port + '/api/config').then((r) => r.json());
    const signup = JSON.stringify({
      username: 'prod.user', displayName: 'Prod User', password: 'production pass 1',
      role: 'student', campus: 'rdhs', ageBand: '13-17', guardianConsent: true
    });
    const closedResponse = await fetch('http://127.0.0.1:' + port + '/api/auth/register', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: signup
    });
    const closedStatus = closedResponse.status;
    await app.close();
    const openApp = createApp({ allowedHosts: ['127.0.0.1'], dbPath: ':memory:', registrationOpen: true });
    await new Promise((resolve) => openApp.server.listen(0, '127.0.0.1', resolve));
    const openPort = openApp.server.address().port;
    const registerResponse = await fetch('http://127.0.0.1:' + openPort + '/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: signup
    });
    const setCookie = registerResponse.headers.get('set-cookie') || '';
    console.log(JSON.stringify({ blocked, wildcardBlocked, config, closedStatus, registerStatus: registerResponse.status, setCookie }));
    await openApp.close();
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: process.cwd(),
    env: { ...process.env, NODE_ENV: 'production', COMMUNITY_ALLOWED_HOSTS: '', COMMUNITY_REGISTRATION_OPEN: '' },
    encoding: 'utf8',
    timeout: 20_000
  });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout.trim().split('\n').at(-1));
  assert.equal(output.blocked, true);
  assert.equal(output.wildcardBlocked, true);
  assert.equal(output.config.registrationOpen, false);
  assert.equal(output.config.name, 'ClassAmigo');
  assert.equal(output.closedStatus, 403, 'registration is closed in production by default');
  assert.equal(output.registerStatus, 200);
  assert.match(output.setCookie, /Secure/, 'secure cookies default on in production');
});

// ------------------------------------------------------------ admin bootstrap

function runAdmin(args, input) {
  return spawnSync(process.execPath, ['server/admin.mjs', ...args], {
    cwd: process.cwd(),
    input,
    encoding: 'utf8',
    timeout: 20_000
  });
}

test('admin CLI creates a verified admin from a stdin password only', async (t) => {
  const dbPath = tempDb();
  const created = runAdmin([
    '--db', dbPath, '--username', 'bootstrap.admin', '--display-name', 'Bootstrap Admin', '--campus', 'rdms'
  ], 'bootstrap password 1\n');
  assert.equal(created.status, 0, created.stderr);
  assert.match(created.stdout, /Created admin/);
  assert.match(created.stdout, /Recovery code/);
  assert.ok(!created.stdout.includes('bootstrap password 1'), 'password is never printed');
  assert.ok(!created.stderr.includes('bootstrap password 1'));

  const ctx = await startApp(t, { dbPath });
  const stored = ctx.app.store.list('users').find((user) => user.username === 'bootstrap.admin');
  assert.equal(stored.role, 'admin');
  assert.equal(stored.verified, true);
  assert.equal(stored.approvalStatus, 'approved');
  assert.match(stored.passwordHash, /^scrypt\$/);
  assert.notEqual(stored.passwordHash, 'bootstrap password 1');

  const loggedIn = await login(ctx, 'bootstrap.admin', 'bootstrap password 1');
  assert.equal(loggedIn.response.status, 200);
  assert.equal(loggedIn.response.json.user.role, 'admin');
  assert.equal(loggedIn.response.json.user.verified, true);

  const again = runAdmin([
    '--db', dbPath, '--username', 'bootstrap.admin', '--display-name', 'Bootstrap Admin'
  ], 'different password 1\n');
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /reset-password/i);

  const shortReset = runAdmin([
    '--db', dbPath, '--username', 'bootstrap.admin', '--reset-password'
  ], 'short\n');
  assert.notEqual(shortReset.status, 0);
  assert.match(shortReset.stderr, /at least 12 characters/);

  const reset = runAdmin([
    '--db', dbPath, '--username', 'bootstrap.admin', '--reset-password'
  ], 'rotated admin password 2\n');
  assert.equal(reset.status, 0, reset.stderr);
  assert.match(reset.stdout, /Password reset/);
  assert.ok(!reset.stdout.includes('rotated admin password 2'));

  const oldLogin = await login(ctx, 'bootstrap.admin', 'bootstrap password 1');
  assert.equal(oldLogin.response.status, 401);
  const newLogin = await login(ctx, 'bootstrap.admin', 'rotated admin password 2');
  assert.equal(newLogin.response.status, 200);
  assert.equal(newLogin.response.json.user.role, 'admin');
});

test('admin CLI refuses to elevate a non-admin or accept a password argument', async (t) => {
  const dbPath = tempDb();
  const ctx = await startApp(t, { dbPath });
  createUser(ctx.app.store, {
    username: 'ordinary.student', displayName: 'Ordinary Student', password: 'student pass 1',
    role: 'student', campus: 'rdhs', ageBand: '13-17', verified: true
  });
  const refused = runAdmin([
    '--db', dbPath, '--username', 'ordinary.student', '--display-name', 'Ordinary Student'
  ], 'should never be applied\n');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /refusing/i);
  assert.equal(ctx.app.store.list('users')[0].role, 'student');

  const withPassword = runAdmin([
    '--db', dbPath, '--username', 'inline.password', '--display-name', 'Inline Password', '--password', 'hidden value 1'
  ], 'stdin password 1\n');
  assert.notEqual(withPassword.status, 0);
  assert.match(withPassword.stderr, /standard input|stdin/i);
  assert.ok(!withPassword.stderr.includes('hidden value 1'));
  assert.ok(!ctx.app.store.list('users').some((user) => user.username === 'inline.password'));
});
