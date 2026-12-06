// Shared real-HTTP/real-SQLite test harness for server/*.test.mjs files.
// Not a test file itself. Every account is synthetic.
import assert from 'node:assert/strict';
import http from 'node:http';
import { createCommunityApp } from './app.mjs';
import { createUser } from './core.mjs';

export const PASSWORD = 'correct horse battery 9';

export function rawRequest(base, path, { method = 'GET', body, headers = {} } = {}) {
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

/** Start the fully composed community app on an ephemeral loopback port. */
export async function startCommunity(t, options = {}) {
  const app = createCommunityApp({ dbPath: ':memory:', push: { publicKey: '', privateKey: '', subject: '' }, ...options });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { await app.close(); });
  return { app, base, store: app.store };
}

export function makeUser(ctx, { username, role, verified = true, campus = 'rdhs' }) {
  return createUser(ctx.store, { username, displayName: username, password: PASSWORD, role, campus, verified });
}

export async function login(ctx, username) {
  const response = await rawRequest(ctx.base, '/api/auth/login', { method: 'POST', body: { username, password: PASSWORD } });
  assert.equal(response.status, 200, response.text);
  const cookie = (response.headers['set-cookie'] || []).map((v) => v.split(';')[0]).join('; ');
  const session = { cookie, csrf: response.json.csrfToken, user: response.json.user };
  return {
    ...session,
    get: (path) => rawRequest(ctx.base, path, { headers: { cookie } }),
    send: (method, path, body) => rawRequest(ctx.base, path, { method, body, headers: { cookie, 'x-csrf-token': session.csrf } })
  };
}

/** Create + log in a user in one step. */
export async function account(ctx, username, role, opts = {}) {
  const user = makeUser(ctx, { username, role, ...opts });
  const client = await login(ctx, username);
  return { user, ...client };
}
