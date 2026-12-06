/**
 * Core HTTP + SQLite foundation for the ClassAmigo community server.
 *
 * Contract: COMMUNITY-API.md. This module deliberately contains no domain
 * routes (classes, study, social, homework); those register through createApp.
 */
import http from 'node:http';
import {
  createHash, randomBytes, scryptSync, timingSafeEqual
} from 'node:crypto';
import { createReadStream, mkdirSync, statSync } from 'node:fs';
import { dirname, extname, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { id, now, fail, str, oneOf, publicUser } from './utils.mjs';
import { resolveBrand, publicBrand } from './brand.mjs';

export const ROLES = Object.freeze(['student', 'teacher', 'parent']);
export const ALL_ROLES = Object.freeze([...ROLES, 'admin']);
export const CAMPUSES = Object.freeze(['rdhs', 'rdms']);
export const AGE_BANDS = Object.freeze(['under13', '13-17', '18+']);
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 200;
export const SESSION_DAYS = 7;
export const MAX_BODY_BYTES = 64 * 1024;
export const GUARDIAN_CONSENT_NOTICE =
  'Guardian consent for members under 18 is declared at signup. It is not independently verified and is not legal proof of consent.';

const SESSION_COOKIE = 'sd_session';
const SCRYPT = Object.freeze({ N: 16384, r: 8, p: 1, keylen: 64, maxmem: 64 * 1024 * 1024 });
const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,23}$/;
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// A real hash verified for unknown usernames so failure timing does not reveal
// whether an account exists. Computed once at module load, never a credential.
const DUMMY_PASSWORD_HASH = hashPassword('dummy-password-never-used-for-login');

// ------------------------------------------------------------------ passwords

export function hashPassword(password) {
  if (typeof password !== 'string') throw fail(400, 'Password must be text.');
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, SCRYPT.keylen, {
    N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: SCRYPT.maxmem
  });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  try {
    if (typeof password !== 'string' || typeof stored !== 'string') return false;
    const parts = stored.split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
    const salt = Buffer.from(parts[4], 'base64');
    const expected = Buffer.from(parts[5], 'base64');
    const actual = scryptSync(password, salt, expected.length, {
      N, r, p, maxmem: SCRYPT.maxmem
    });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function safeEqualText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function validatePassword(password) {
  if (typeof password !== 'string') throw fail(400, 'Password must be text.');
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw fail(400, `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`);
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    throw fail(400, `Password must be at most ${PASSWORD_MAX_LENGTH} characters.`);
  }
  return password;
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

// --------------------------------------------------------------------- store

/**
 * SQLite document store. Each record lives in `documents` as JSON with the
 * record id duplicated into a column for lookups. Checksums/tokens never
 * travel outside this module.
 */
export function createStore(dbPath = ':memory:') {
  if (typeof dbPath !== 'string' || !dbPath) throw new Error('dbPath must be a file path or :memory:.');
  if (dbPath !== ':memory:') mkdirSync(dirname(resolve(dbPath)), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    try { db.exec('PRAGMA journal_mode = WAL;'); } catch { /* filesystem without WAL */ }
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS documents (
      type TEXT NOT NULL,
      id TEXT NOT NULL,
      doc TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (type, id)
    );
    CREATE INDEX IF NOT EXISTS documents_type_idx ON documents(type);
    CREATE UNIQUE INDEX IF NOT EXISTS documents_username_unique
      ON documents(lower(json_extract(doc, '$.username')))
      WHERE type = 'users';
  `);

  const selectOne = db.prepare('SELECT doc FROM documents WHERE type = ? AND id = ?');
  const selectAll = db.prepare('SELECT doc FROM documents WHERE type = ? ORDER BY rowid ASC');
  const upsert = db.prepare(`
    INSERT INTO documents(type, id, doc, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(type, id) DO UPDATE SET doc = excluded.doc, updated_at = excluded.updated_at
  `);
  const remove = db.prepare('DELETE FROM documents WHERE type = ? AND id = ?');

  let depth = 0;
  let closed = false;

  const store = {
    get(type, recordId) {
      if (typeof type !== 'string' || typeof recordId !== 'string') return null;
      const row = selectOne.get(type, recordId);
      if (!row) return null;
      try { return JSON.parse(row.doc); } catch { return null; }
    },
    list(type) {
      if (typeof type !== 'string') return [];
      const rows = selectAll.all(type);
      const out = [];
      for (const row of rows) {
        try { out.push(JSON.parse(row.doc)); } catch { /* skip corrupt row */ }
      }
      return out;
    },
    put(type, record) {
      if (typeof type !== 'string' || !type) throw new Error('Record type is required.');
      if (!record || typeof record !== 'object' || Array.isArray(record)) {
        throw new Error('Record must be an object.');
      }
      if (typeof record.id !== 'string' || !record.id) throw new Error('Record id is required.');
      const doc = JSON.stringify(record);
      if (Buffer.byteLength(doc) > 1024 * 1024) throw new Error('Record is too large.');
      const stamp = now();
      upsert.run(type, record.id, doc, stamp, stamp);
      return record;
    },
    delete(type, recordId) {
      const result = remove.run(type, recordId);
      return Number(result.changes) > 0;
    },
    tx(fn) {
      if (typeof fn !== 'function') throw new Error('tx needs a function.');
      if (depth > 0) return fn();
      depth += 1;
      let begun = false;
      try {
        db.exec('BEGIN IMMEDIATE;');
        begun = true;
        const result = fn();
        db.exec('COMMIT;');
        return result;
      } catch (error) {
        if (begun) {
          try { db.exec('ROLLBACK;'); } catch { /* transaction already gone */ }
        }
        throw error;
      } finally {
        depth -= 1;
      }
    },
    close() {
      if (closed) return;
      closed = true;
      try { db.close(); } catch { /* already closed */ }
    }
  };
  return store;
}

// --------------------------------------------------------------------- users

export function normalizeUsername(value) {
  const username = str(value, 24).toLowerCase();
  if (!USERNAME_PATTERN.test(username)) {
    throw fail(400, 'Username must be 3-24 characters: letters, numbers, dot, dash or underscore, starting with a letter or number.');
  }
  return username;
}

export function findUserByUsername(store, username) {
  if (typeof username !== 'string') return null;
  const wanted = username.trim().toLowerCase();
  if (!wanted) return null;
  return store.list('users').find((user) => user.username === wanted) ?? null;
}

export function createUser(store, input) {
  const username = normalizeUsername(input?.username);
  const displayName = str(input?.displayName, 60);
  const role = oneOf(input?.role, ALL_ROLES);
  const campus = oneOf(input?.campus, CAMPUSES);
  const password = validatePassword(input?.password);
  return store.tx(() => {
    if (findUserByUsername(store, username)) throw fail(409, 'That username is already taken.');
    const record = {
      id: id(),
      username,
      displayName,
      role,
      campus,
      verified: Boolean(input.verified),
      passwordHash: hashPassword(password),
      createdAt: now(),
      leaderboardOptIn: Boolean(input.leaderboardOptIn),
      ageBand: input.ageBand ?? null,
      guardianConsent: input.guardianConsent ?? null,
      approvalStatus: input.verified ? 'approved' : 'pending'
    };
    if (record.verified) {
      record.verifiedAt = now();
      record.verifiedBy = input.verifiedBy ?? null;
    }
    store.put('users', record);
    return record;
  });
}

function recoveryDigest(code) {
  return digest(code.replace(/[^A-Za-z0-9]/g, '').toUpperCase());
}

export function issueRecoveryCode(store, userId) {
  const raw = Array.from({ length: 10 }, () => {
    const index = randomBytes(1)[0] % RECOVERY_ALPHABET.length;
    return RECOVERY_ALPHABET[index];
  }).join('');
  const recoveryCode = `${raw.slice(0, 5)}-${raw.slice(5)}`;
  const user = store.get('users', userId);
  if (!user) throw fail(404, 'User not found.');
  const updated = { ...user, recoveryCodeHash: recoveryDigest(recoveryCode), recoveryCodeIssuedAt: now() };
  delete updated.recoveryCodeUsedAt;
  store.put('users', updated);
  return recoveryCode;
}

// ------------------------------------------------------------------- sessions

function sessionTokenFromRequest(req) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== SESSION_COOKIE) continue;
    const raw = part.slice(index + 1).trim();
    try { return decodeURIComponent(raw); } catch { return raw; }
  }
  return null;
}

function createSession(store, userId) {
  const token = randomBytes(32).toString('base64url');
  const session = {
    id: digest(token),
    userId,
    csrfToken: randomBytes(32).toString('base64url'),
    createdAt: now(),
    expiresAt: new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000).toISOString()
  };
  store.put('sessions', session);
  return { token, session };
}

function loadSession(store, req) {
  const token = sessionTokenFromRequest(req);
  if (!token) return null;
  const session = store.get('sessions', digest(token));
  if (!session) return null;
  if (Date.parse(session.expiresAt) <= Date.now()) {
    store.delete('sessions', session.id);
    return null;
  }
  return session;
}

function sessionCookie(token, secureCookies, maxAgeSeconds = SESSION_DAYS * 24 * 60 * 60) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}` +
    (secureCookies ? '; Secure' : '');
}

// --------------------------------------------------------------------- audit

function audit(store, action, { actorId = null, targetId = null, ip = null, detail = null } = {}) {
  try {
    store.put('audit', {
      id: id(), action, actorId, targetId, ip,
      detail: detail && typeof detail === 'object' ? detail : null,
      createdAt: now()
    });
  } catch { /* auditing must never break a request */ }
}

// -------------------------------------------------------------------- router

function compilePath(path) {
  const keys = [];
  const pattern = path.split('/').map((segment) => {
    if (segment.startsWith(':')) {
      const key = segment.slice(1);
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`Bad route parameter in ${path}`);
      keys.push(key);
      return '([^/]+)';
    }
    return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('/');
  return { regex: new RegExp(`^${pattern}/?$`), keys };
}

function createRouter() {
  const routes = [];
  const add = (method, path, handler, isPublic) => {
    if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('Route path must start with /.');
    if (typeof handler !== 'function') throw new Error(`Route ${method} ${path} needs a handler function.`);
    routes.push({ method, path, handler, isPublic, ...compilePath(path) });
    return router;
  };
  const router = {
    get: (path, handler) => add('GET', path, handler, false),
    post: (path, handler) => add('POST', path, handler, false),
    put: (path, handler) => add('PUT', path, handler, false),
    patch: (path, handler) => add('PATCH', path, handler, false),
    delete: (path, handler) => add('DELETE', path, handler, false),
    /** Explicitly unauthenticated routes. Domain routes should not use these. */
    public: {
      get: (path, handler) => add('GET', path, handler, true),
      post: (path, handler) => add('POST', path, handler, true),
      put: (path, handler) => add('PUT', path, handler, true),
      patch: (path, handler) => add('PATCH', path, handler, true),
      delete: (path, handler) => add('DELETE', path, handler, true)
    },
    routes
  };
  return router;
}

export function paramsFor(route, pathname) {
  const match = route.regex.exec(pathname);
  if (!match) return null;
  const params = {};
  route.keys.forEach((key, index) => {
    try { params[key] = decodeURIComponent(match[index + 1]); } catch { params[key] = match[index + 1]; }
  });
  return params;
}

// -------------------------------------------------------------- rate limiting

function createLimiter() {
  const buckets = new Map();
  let lastSweep = 0;

  const current = (key, windowMs) => {
    const stamp = Date.now();
    if (stamp - lastSweep > 60_000) {
      lastSweep = stamp;
      for (const [bucketKey, bucket] of buckets) {
        if (bucket.resetAt <= stamp) buckets.delete(bucketKey);
      }
    }
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= stamp) {
      bucket = { count: 0, resetAt: stamp + windowMs };
      buckets.set(key, bucket);
    }
    return bucket;
  };

  return {
    check(key, max, windowMs) {
      const bucket = current(key, windowMs);
      if (bucket.count >= max) {
        return { allowed: false, retryAfter: Math.max(1, Math.ceil((bucket.resetAt - Date.now()) / 1000)) };
      }
      return { allowed: true, retryAfter: 0 };
    },
    hit(key, windowMs) {
      current(key, windowMs).count += 1;
    },
    consume(key, max, windowMs) {
      const bucket = current(key, windowMs);
      if (bucket.count >= max) {
        return { allowed: false, retryAfter: Math.max(1, Math.ceil((bucket.resetAt - Date.now()) / 1000)) };
      }
      bucket.count += 1;
      return { allowed: true, retryAfter: 0, remaining: max - bucket.count };
    },
    clear(key) { buckets.delete(key); }
  };
}

// -------------------------------------------------------------------- helpers

function clientIp(req) {
  return req.socket?.remoteAddress || 'unknown';
}

function hostWithoutPort(host) {
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return end > 0 ? host.slice(1, end) : host;
  }
  return host.split(':')[0];
}

function hostAllowed(hostHeader, allowedHosts) {
  if (!hostHeader) return false;
  const full = hostHeader.trim().toLowerCase().replace(/\.$/, '');
  const bare = hostWithoutPort(full);
  return allowedHosts.some((allowed) => {
    const candidate = String(allowed).trim().toLowerCase().replace(/\.$/, '');
    return candidate === full || candidate === bare;
  });
}

function originAllowed(req, hostHeader) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (origin === 'null') return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return parsed.host.toLowerCase() === String(hostHeader).toLowerCase();
  } catch {
    return false;
  }
}

function sendJson(res, status, body, extraHeaders = {}) {
  if (res.writableEnded) return;
  if (res.headersSent) {
    res.end();
    return;
  }
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...extraHeaders
  });
  res.end(payload);
}

function sendError(res, error, log = false) {
  if (res.writableEnded) return;
  const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599
    ? error.status
    : 500;
  const message = status >= 500 ? 'Internal server error.' : (error?.message || 'Request failed.');
  if (status >= 500 && log) console.error('[community]', error);
  sendJson(res, status, { error: message });
}

function readJsonBody(req) {
  return new Promise((resolvePromise, reject) => {
    let size = 0;
    const chunks = [];
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return reject(fail(413, 'Request body is too large.'));
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolvePromise({});
      let parsed;
      try { parsed = JSON.parse(text); } catch { return reject(fail(400, 'Body must be valid JSON.')); }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return reject(fail(400, 'Body must be a JSON object.'));
      }
      resolvePromise(parsed);
    });
    req.on('error', reject);
  });
}

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json'
};

function serveStatic(req, res, staticDir, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return false; }
  if (decoded.includes('\0')) return false;
  const root = resolve(staticDir);
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  let filePath = resolve(root, relative);
  if (filePath !== root && !filePath.startsWith(root + sep)) return false;
  if (!extname(filePath)) {
    let isFile = false;
    try { isFile = statSync(filePath).isFile(); } catch { /* missing */ }
    if (!isFile) filePath = resolve(root, 'index.html');
  }
  try {
    const stats = statSync(filePath);
    if (!stats.isFile()) return false;
    const headers = {
      'content-type': CONTENT_TYPES[extname(filePath).toLowerCase()] || 'application/octet-stream',
      'content-length': stats.size,
      'cache-control': 'no-cache'
    };
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end(), true;
    const stream = createReadStream(filePath);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ app

/**
 * createApp follows the constructor defaults in COMMUNITY-API.md. In
 * production it fails closed: allowedHosts must be explicit (option or
 * COMMUNITY_ALLOWED_HOSTS), secure cookies default on, and registration stays
 * closed unless COMMUNITY_REGISTRATION_OPEN === 'true'.
 */
export function createApp(options = {}) {
  if (!options || typeof options !== 'object') throw new Error('createApp options must be an object.');
  const production = process.env.NODE_ENV === 'production';

  let allowedHosts = options.allowedHosts;
  if (allowedHosts === undefined && production) {
    allowedHosts = String(process.env.COMMUNITY_ALLOWED_HOSTS || '')
      .split(',').map((entry) => entry.trim()).filter(Boolean);
  }
  if (allowedHosts === undefined) allowedHosts = ['localhost', '127.0.0.1'];
  if (!Array.isArray(allowedHosts) || allowedHosts.length === 0) {
    throw new Error('allowedHosts must be a non-empty array.');
  }
  allowedHosts = allowedHosts.map((entry) => String(entry).trim().toLowerCase()).filter(Boolean);
  if (allowedHosts.length === 0) throw new Error('allowedHosts must be a non-empty array.');
  if (production && allowedHosts.includes('*')) {
    throw new Error('Production allowedHosts cannot contain a wildcard.');
  }

  const dbPath = options.dbPath ?? ':memory:';
  const secureCookies = options.secureCookies ?? (production ? true : false);
  const registrationOpen = options.registrationOpen ?? (production
    ? process.env.COMMUNITY_REGISTRATION_OPEN === 'true'
    : true);
  if (typeof secureCookies !== 'boolean') throw new Error('secureCookies must be true or false.');
  if (typeof registrationOpen !== 'boolean') throw new Error('registrationOpen must be true or false.');
  const staticDir = options.staticDir ?? null;
  const brand = options.brand ?? resolveBrand({});
  const register = options.register ?? [];
  if (!Array.isArray(register)) throw new Error('register must be an array of functions.');

  const store = createStore(dbPath);
  const limiter = createLimiter();
  const router = createRouter();

  // ---- core public routes
  router.public.get('/api/health', () => ({ ok: true, service: 'community' }));

  router.public.get('/api/config', () => ({
    name: brand.productName,
    // Legacy string fields kept for older clients; `branding` is the full
    // white-label display configuration (presentation only, never access).
    community: brand.schoolName ?? brand.productName,
    district: brand.schoolFullName ?? null,
    brand: brand.schoolFullName ? `${brand.productName} · ${brand.schoolFullName}` : brand.productName,
    branding: publicBrand(brand),
    unofficial: true,
    capabilities: {
      ai: false,
      externalReminders: false,
      // Only composed apps install the optional push routes. A separate flag
      // reports whether delivery is actually configured; never conflate the two.
      ...(options.pushInstalled === true
        ? { push: true, pushConfigured: options.pushConfigured === true }
        : {})
    },
    communityEnabled: true,
    registrationOpen,
    passwordMinLength: PASSWORD_MIN_LENGTH,
    passwordMaxLength: PASSWORD_MAX_LENGTH,
    roles: [...ROLES],
    campuses: [...CAMPUSES],
    ageBands: [...AGE_BANDS],
    guardianConsentRequiredForMinors: true,
    guardianConsentIsVerification: false,
    guardianConsentNotice: GUARDIAN_CONSENT_NOTICE,
    adminApprovalRequired: true,
    recoveryCodes: true,
    sessionDays: SESSION_DAYS,
    maxBodyBytes: MAX_BODY_BYTES
  }));

  router.public.post('/api/auth/register', ({ store: db, body, req, res }) => {
    if (!registrationOpen) throw fail(403, 'Registration is closed.');
    const ip = clientIp(req);
    const limit = limiter.consume(`register:${ip}`, 40, 60 * 60 * 1000);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfter));
      throw fail(429, 'Too many signup attempts. Try again later.');
    }

    const role = oneOf(body.role, ALL_ROLES);
    if (role === 'admin') throw fail(403, 'Admin accounts cannot be created through registration.');
    const ageBand = oneOf(body.ageBand, AGE_BANDS);
    if (ageBand === 'under13') {
      throw fail(403, 'Users under 13 cannot create an account.');
    }
    if (ageBand === '13-17' && body.guardianConsent !== true) {
      throw fail(400, 'A guardian must consent for users aged 13-17. This is a declared consent, not legal verification.');
    }

    const user = createUser(db, {
      username: body.username,
      displayName: body.displayName,
      password: body.password,
      role,
      campus: body.campus,
      verified: false,
      ageBand,
      guardianConsent: ageBand === '13-17'
        ? { declared: true, declaredAt: now(), verification: 'not-verified' }
        : { declared: false, verification: 'not-required' }
    });

    const recoveryCode = issueRecoveryCode(db, user.id);
    const previous = loadSession(db, req);
    if (previous) db.delete('sessions', previous.id);
    const { token, session } = createSession(db, user.id);
    res.setHeader('Set-Cookie', sessionCookie(token, secureCookies));
    audit(db, 'register', { actorId: user.id, targetId: user.id, ip, detail: { role, campus: user.campus, ageBand } });
    return { user: publicUser(user), csrfToken: session.csrfToken, recoveryCode };
  });

  router.public.post('/api/auth/login', ({ store: db, body, req, res }) => {
    const ip = clientIp(req);
    const username = str(body.username, 24).toLowerCase();
    const password = body.password;
    if (typeof password !== 'string' || !password) throw fail(400, 'Password is required.');
    if (password.length > PASSWORD_MAX_LENGTH) throw fail(400, 'Password is too long.');
    const limit = limiter.check(`login:${ip}`, 8, 5 * 60 * 1000);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfter));
      throw fail(429, 'Too many sign-in attempts. Try again later.');
    }
    const user = findUserByUsername(db, username);
    const valid = verifyPassword(password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);
    if (!user || !valid) {
      limiter.hit(`login:${ip}`, 5 * 60 * 1000);
      audit(db, 'login_failed', { ip, detail: { username } });
      throw fail(401, 'Invalid username or password.');
    }

    limiter.clear(`login:${ip}`);
    const existing = loadSession(db, req);
    if (existing) db.delete('sessions', existing.id);
    const { token, session } = createSession(db, user.id);
    res.setHeader('Set-Cookie', sessionCookie(token, secureCookies));
    audit(db, 'login', { actorId: user.id, ip });
    return { user: publicUser(user), csrfToken: session.csrfToken };
  });

  router.public.get('/api/auth/me', ({ store: db, req }) => {
    const session = loadSession(db, req);
    if (!session) return { user: null, csrfToken: null };
    const user = db.get('users', session.userId);
    if (!user) {
      db.delete('sessions', session.id);
      return { user: null, csrfToken: null };
    }
    return { user: publicUser(user), csrfToken: session.csrfToken };
  });

  router.public.post('/api/auth/logout', ({ store: db, req, res }) => {
    const session = loadSession(db, req);
    if (session) {
      db.delete('sessions', session.id);
      audit(db, 'logout', { actorId: session.userId, ip: clientIp(req) });
    }
    res.setHeader('Set-Cookie', sessionCookie('', secureCookies, 0));
    return { ok: true };
  });

  router.public.post('/api/auth/recover', ({ store: db, body, req, res }) => {
    const ip = clientIp(req);
    const limit = limiter.check(`recover:${ip}`, 8, 15 * 60 * 1000);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfter));
      throw fail(429, 'Too many recovery attempts. Try again later.');
    }
    const username = str(body.username, 24).toLowerCase();
    const recoveryCode = str(body.recoveryCode, 40);
    const password = validatePassword(body.password);
    const user = findUserByUsername(db, username);

    if (!user || !user.recoveryCodeHash || !safeEqualText(user.recoveryCodeHash, recoveryDigest(recoveryCode))) {
      limiter.hit(`recover:${ip}`, 15 * 60 * 1000);
      audit(db, 'recover_failed', { ip, detail: { username } });
      throw fail(401, 'Invalid username or recovery code.');
    }

    const updated = {
      ...user,
      passwordHash: hashPassword(password),
      recoveryCodeUsedAt: now(),
      passwordChangedAt: now()
    };
    delete updated.recoveryCodeHash;
    delete updated.recoveryCodeIssuedAt;
    db.tx(() => {
      db.put('users', updated);
      for (const session of db.list('sessions')) {
        if (session.userId === user.id) db.delete('sessions', session.id);
      }
    });

    const { token, session } = createSession(db, user.id);
    res.setHeader('Set-Cookie', sessionCookie(token, secureCookies));
    const replacementCode = issueRecoveryCode(db, user.id);
    audit(db, 'recover', { actorId: user.id, targetId: user.id, ip });
    return { user: publicUser(updated), csrfToken: session.csrfToken, recoveryCode: replacementCode };
  });

  router.patch('/api/me', ({ store: db, user, body, req }) => {
    const changes = {};
    if (Object.hasOwn(body, 'displayName')) changes.displayName = str(body.displayName, 60);
    if (Object.hasOwn(body, 'leaderboardOptIn')) {
      if (typeof body.leaderboardOptIn !== 'boolean') throw fail(400, 'leaderboardOptIn must be true or false.');
      changes.leaderboardOptIn = body.leaderboardOptIn;
    }
    if (!Object.keys(changes).length) throw fail(400, 'Provide displayName or leaderboardOptIn.');
    const updated = { ...user, ...changes };
    db.put('users', updated);
    audit(db, 'profile_update', {
      actorId: user.id, targetId: user.id, ip: clientIp(req),
      detail: { fields: Object.keys(changes) }
    });
    return { user: publicUser(updated) };
  });

  router.get('/api/admin/users', ({ store: db, user }) => {
    requireVerifiedAdmin(user);
    const items = db.list('users')
      .slice()
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      .map(publicUser);
    return { items };
  });

  router.patch('/api/admin/users/:id', ({ store: db, user, body, params, req }) => {
    requireVerifiedAdmin(user);
    if (typeof body.verified !== 'boolean') throw fail(400, 'verified must be true or false.');
    const target = db.get('users', params.id);
    if (!target) throw fail(404, 'User not found.');
    if (target.id === user.id && body.verified === false) {
      throw fail(400, 'You cannot remove your own verified status.');
    }
    const updated = {
      ...target,
      verified: body.verified,
      approvalStatus: body.verified ? 'approved' : 'pending',
      verifiedAt: body.verified ? now() : null,
      verifiedBy: body.verified ? user.id : null
    };
    db.put('users', updated);
    audit(db, 'admin_verify', {
      actorId: user.id, targetId: target.id, ip: clientIp(req),
      detail: { verified: body.verified }
    });
    return { item: publicUser(updated) };
  });

  // ---- domain modules
  try {
    for (const registrar of register) {
      if (typeof registrar !== 'function') throw new Error('Every register entry must be a function.');
      registrar(router);
    }
  } catch (error) {
    store.close();
    throw error;
  }

  // ---- request pipeline
  async function handle(req, res) {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('cache-control', 'no-store');

    const hostHeader = req.headers.host;
    if (!hostAllowed(hostHeader, allowedHosts)) {
      return sendJson(res, 403, { error: 'Unrecognized host.' });
    }

    let url;
    try {
      url = new URL(req.url || '/', `http://${hostHeader}`);
    } catch {
      return sendJson(res, 400, { error: 'Bad request URL.' });
    }
    const pathname = url.pathname;

    if (!pathname.startsWith('/api')) {
      if (staticDir && serveStatic(req, res, staticDir, pathname)) return undefined;
      return sendJson(res, 404, { error: 'Not found.' });
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'cache-control': 'no-store', allow: 'GET, POST, PUT, PATCH, DELETE' });
      return res.end();
    }

    const ip = clientIp(req);
    const globalLimit = limiter.consume(`global:${ip}`, 600, 60 * 1000);
    if (!globalLimit.allowed) {
      res.setHeader('Retry-After', String(globalLimit.retryAfter));
      return sendJson(res, 429, { error: 'Too many requests. Try again later.' });
    }

    const unsafe = !SAFE_METHODS.has(req.method);
    if (unsafe) {
      if (req.headers['sec-fetch-site'] === 'cross-site') {
        return sendJson(res, 403, { error: 'Cross-origin request rejected.' });
      }
      if (!originAllowed(req, hostHeader)) {
        return sendJson(res, 403, { error: 'Cross-origin request rejected.' });
      }
    }

    let matched = null;
    let methodMismatch = false;
    for (const route of router.routes) {
      const params = paramsFor(route, pathname);
      if (!params) continue;
      if (route.method !== req.method) {
        methodMismatch = true;
        continue;
      }
      matched = { route, params };
      break;
    }
    if (!matched) {
      if (methodMismatch) return sendJson(res, 405, { error: 'Method not allowed.' });
      return sendJson(res, 404, { error: 'Not found.' });
    }

    const { route, params } = matched;
    const session = loadSession(store, req);
    let user = null;
    if (session) {
      user = store.get('users', session.userId);
      if (!user) {
        store.delete('sessions', session.id);
      }
    }
    if (!route.isPublic && !user) {
      return sendJson(res, 401, { error: 'Sign in required.' });
    }
    if (session && user && unsafe) {
      const supplied = req.headers['x-csrf-token'];
      if (!safeEqualText(session.csrfToken, typeof supplied === 'string' ? supplied : '')) {
        return sendJson(res, 403, { error: 'Invalid CSRF token.' });
      }
    }

    let body = {};
    if (unsafe) {
      const contentLength = Number(req.headers['content-length'] || 0);
      if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
        return sendJson(res, 413, { error: 'Request body is too large.' });
      }
      const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      const hasBody = contentLength > 0 || Boolean(req.headers['transfer-encoding']);
      if (hasBody && contentType !== 'application/json') {
        return sendJson(res, 415, { error: 'Content-Type must be application/json.' });
      }
      body = await readJsonBody(req);
    }

    const query = Object.fromEntries(url.searchParams.entries());
    const result = await route.handler({
      store, user, body, params, query, req, res, publicUser,
      session: session ? { expiresAt: session.expiresAt } : null
    });
    if (res.writableEnded) return undefined;
    return sendJson(res, 200, result === undefined ? {} : result);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => sendError(res, error, true));
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5_000;

  return {
    server,
    store,
    async close() {
      await new Promise((resolvePromise) => {
        if (!server.listening) return resolvePromise();
        server.close(resolvePromise);
        server.closeIdleConnections?.();
      });
      store.close();
    }
  };
}

function requireVerifiedAdmin(user) {
  if (!user || user.role !== 'admin' || !user.verified) {
    throw fail(403, 'Verified administrator access required.');
  }
}
