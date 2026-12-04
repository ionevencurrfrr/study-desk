# Community core API (implemented)

Module: core. Files: `server/core.mjs`, `server/utils.mjs`, `server/admin.mjs`, `server/core.test.mjs`.
Contract: `COMMUNITY-API.md`. Runtime: Node 26 ESM, `node:http`, `node:sqlite`, no external dependencies.

## createApp

```js
import { createApp } from './server/core.mjs';
const { server, store, close } = createApp({
  dbPath: './data/community.sqlite', // default ':memory:'
  register: [registerClassrooms, registerStudy, registerSocial, registerHomework],
  secureCookies: false,              // default false; true by default in production
  allowedHosts: ['localhost', '127.0.0.1'],
  registrationOpen: true,            // default true; production defaults closed
  staticDir: './dist'                // optional; null disables static serving
});
server.listen(process.env.PORT || 8787, '127.0.0.1');
```

- `server` is a Node HTTP server and is not listening until the caller calls `listen`.
- `store` is the SQLite store (see below).
- `close()` closes the HTTP server (if listening) and the store. `store.close()` is idempotent.
- A route registration function is `(router) => { ... }`. Registration happens synchronously in `createApp`.
- Missing `dbPath` means an in-memory database. Production deployments must pass a file path.

### Production fail-closed behavior

`NODE_ENV=production` changes constructor defaults:

- `allowedHosts` must be explicit, either via the option or `COMMUNITY_ALLOWED_HOSTS`
  (comma-separated). Missing/empty throws at startup. `*` throws.
- `secureCookies` defaults to `true`.
- `registrationOpen` defaults to `false` unless `COMMUNITY_REGISTRATION_OPEN=true`.
  Passing `registrationOpen: true` explicitly also opens it (deliberate operator choice).

Non-production keeps the contract defaults (`allowedHosts` localhost/127.0.0.1,
`secureCookies:false`, `registrationOpen:true`), which is what tests rely on.

## Handler context and router

```js
router.get('/api/classes/:id', ({ store, user, body, params, query, req, res, publicUser, session }) => {
  // user is the full validated user record for access checks; never return it raw.
  return { item: { id: params.id } }; // 200 JSON
});
```

- Methods: `.get`, `.post`, `.patch`, `.delete`; paths include `/api`.
- Domain routes are authenticated by default. Public routes must be explicit:
  `router.public.get(...)`, `.post`, `.patch`, `.delete`.
- Handler return values become JSON with status 200. Throw `fail(status, message)` from
  `server/utils.mjs` for public errors (`{error}`). Unknown errors become `500` with a generic message.
- All success and error responses set `content-type: application/json; charset=utf-8`,
  `cache-control: no-store`, `x-content-type-options: nosniff`, `referrer-policy: no-referrer`,
  `x-frame-options: DENY`.
- Query values are strings; repeated keys keep the last value.
- Handlers may set response headers through `res` before returning, but should not end the response.

## Core routes

| Method | Path | Auth | Body | Response |
| --- | --- | --- | --- | --- |
| GET | `/api/health` | public | – | `{ok:true,service:'community'}` |
| GET | `/api/config` | public | – | capabilities, see below |
| POST | `/api/auth/register` | public | `{username,displayName,password,role,campus,ageBand,guardianConsent}` | `{user,csrfToken,recoveryCode}` |
| POST | `/api/auth/login` | public | `{username,password}` | `{user,csrfToken}` |
| GET | `/api/auth/me` | optional session | – | `{user,csrfToken}` or `{user:null,csrfToken:null}` |
| POST | `/api/auth/logout` | optional session | – | `{ok:true}`, clears cookie |
| POST | `/api/auth/recover` | public | `{username,recoveryCode,password}` | `{user,csrfToken}` |
| PATCH | `/api/me` | session | `{displayName?,leaderboardOptIn?}` | `{user}` |
| GET | `/api/admin/users` | verified admin | – | `{items:[publicUser]}` |
| PATCH | `/api/admin/users/:id` | verified admin | `{verified:boolean}` | `{item:publicUser}` |

Status codes: `200` success, `400` validation/body errors, `401` unauthenticated or bad
credentials, `403` forbidden/host/origin/CSRF/closed registration/under-13, `404` unknown
route or user, `405` wrong method, `409` duplicate username, `413` body too large,
`415` non-JSON body, `429` rate limit.

`publicUser` is exactly `{id,username,displayName,role,campus,verified,leaderboardOptIn}`.
No core response ever includes `passwordHash`, `recoveryCodeHash`, age band or consent internals.

### Config response

```json
{
  "name": "StuddyBuddy",
  "community": "River Dell",
  "unofficial": true,
  "capabilities": { "ai": false, "externalReminders": false },
  "communityEnabled": true,
  "registrationOpen": true,
  "passwordMinLength": 12,
  "passwordMaxLength": 200,
  "roles": ["student", "teacher", "parent"],
  "campuses": ["rdhs", "rdms"],
  "ageBands": ["under13", "13-17", "18+"],
  "guardianConsentRequiredForMinors": true,
  "guardianConsentIsVerification": false,
  "guardianConsentNotice": "Guardian consent ... is not independently verified ...",
  "adminApprovalRequired": true,
  "recoveryCodes": true,
  "sessionDays": 7,
  "maxBodyBytes": 65536
}
```

`community` is the string `"River Dell"` (parent UI contract); `communityEnabled:true` is the
boolean flag. Extra config fields are additive.

## Registration, approval and age rules

- Roles: `student`, `teacher`, `parent`, `admin`. Public signup accepts only the first three;
  `admin` returns 403. The requested role never grants verification or privileges; every
  public signup is stored `verified:false`, `approvalStatus:'pending'`.
- Campuses: `rdhs`, `rdms`.
- Usernames are trimmed and lowercased; `^[a-z0-9][a-z0-9._-]{2,23}$` (3–24 chars).
  Duplicate (case-insensitive) returns 409.
- Display names are trimmed, 1–60 characters.
- Passwords are 12–200 characters and are used exactly as supplied (leading/trailing spaces are
  significant; they are never trimmed), hashed with `scrypt` (`N=16384,r=8,p=1`, 16-byte salt,
  64-byte key) in `scrypt$N$r$p$salt$hash` format. Verification uses `timingSafeEqual`; unknown
  usernames still run a dummy verify to avoid timing-based account enumeration.
- `ageBand` is required: `under13`, `13-17`, `18+`.
  `under13` is rejected with 403 and no account.
  `13-17` requires `guardianConsent:true`, otherwise 400. Consent is stored as
  `{declared:true,verification:'not-verified'}` and the caveat is returned in the error/config.
  This is a declaration, not legal verification and not proof of a school relationship.
- No campus dropdown or signup field grants class membership, verification or guardian proof.
- A verified admin approves accounts with `PATCH /api/admin/users/:id {verified:true}`.
  Approval sets `approvalStatus:'approved'`, `verifiedAt` and `verifiedBy`, but never changes
  the requested role. Self-demotion through this endpoint is rejected with 400 to avoid lockout.

## Sessions and security

- Cookie: `sd_session=<random 32-byte token>; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`,
  plus `Secure` when `secureCookies` is true. The database stores only a SHA-256 digest of the token.
- `csrfToken` is 32 random bytes (base64url) stored on the session and returned by login,
  register, recover and `/auth/me`.
- Every unsafe request (`POST`, `PATCH`, `PUT`, `DELETE`) that carries a valid session must send
  a matching `x-csrf-token`; otherwise 403. This applies even to public auth paths when an old
  session cookie is present.
- Unsafe requests with an `Origin` header must match the request `Host`; `Origin:null` and
  cross-origin values are 403. `Sec-Fetch-Site:cross-site` is 403 even without Origin.
- Host header allowlist is checked before routing (DNS-rebinding guard); unknown hosts are
  403 `{error:'Unrecognized host.'}`.
- JSON bodies are limited to 64 KiB. Oversized `Content-Length` gets 413 before reading;
  chunked overflow is counted and rejected at 413. Non-empty bodies must be
  `application/json`, otherwise 415. Malformed JSON and non-object JSON are 400.
- Rate limits (in-memory, per source IP, per app instance):
  - global API: 600 requests/minute;
  - login failures: 8 per 5 minutes (successful login clears the bucket);
  - registration attempts: 40 per hour;
  - recovery failures: 8 per 15 minutes.
  Exceeded limits return 429 with `Retry-After`.
- Audit records (`store.list('audit')`) are written for register, login, failed login, logout,
  recovery, failed recovery, profile changes, admin verification and CLI bootstrap/reset.
  Audit details never include passwords or recovery codes.
- Session expiry is 7 days. Expired sessions are deleted when loaded. Login rotates the session
  id (an existing cookie session is deleted). Password recovery deletes all of that user's sessions.
- `PATCH /api/me` ignores `role`, `verified` and any other extra fields; only `displayName` and
  `leaderboardOptIn` can change.
- `POST /api/auth/recover` consumes the code. It returns a fresh replacement recovery code once; the old code is invalid. Save the replacement privately.
- Logout is public/idempotent so a stale cookie can always be cleared. If the request carries a
  valid session it still needs the CSRF token and same-origin checks as any unsafe request.

## Store

Real `node:sqlite` database (`documents` table: type, id, JSON doc, timestamps). Methods:

- `get(type,id)` → parsed object or `null`
- `list(type)` → parsed objects in insertion order
- `put(type,record)` → requires a non-empty string `id`; returns the same record
- `delete(type,id)` → boolean
- `tx(fn)` → synchronous transaction (`BEGIN IMMEDIATE`; nested calls join the outer transaction)
- `close()`

Users are stored as type `users`, sessions as `sessions`, audit as `audit`. A unique SQLite
index enforces case-insensitive username uniqueness. Domain modules own their own types.
Store records are returned exactly as written; document timestamps are not injected.

## Static serving

When `staticDir` is set, non-`/api` GET/HEAD requests serve files from that directory with
path-traversal protection. `/` and extensionless paths (including `/local`) fall back to
`index.html`, so the existing local study app remains reachable at `/local` while the SPA shell
handles client routes. Unknown `/api` paths always return JSON 404.

## Admin bootstrap CLI

```bash
node server/admin.mjs --db ./data/community.sqlite \
  --username site.admin --display-name "Site Admin" --campus rdhs
# password is read from stdin (hidden when TTY); confirm twice on TTY

node server/admin.mjs --db ./data/community.sqlite --username site.admin --reset-password
```

- `--db` defaults to `COMMUNITY_DB_PATH` or `./data/community.sqlite`.
- Passwords are never accepted as flags (`--password` is rejected), never echoed and never
  written to source. Piped input order is: username (if missing), display name (if missing),
  password. Example: `printf 'admin pass 123\n' | node server/admin.mjs --db ... --username ... --display-name ...`.
- Creating a new account produces `role:'admin'`, `verified:true`, `approvalStatus:'approved'`,
  `ageBand:'18+'` and prints a one-time recovery code.
- An existing non-admin username is refused (no silent elevation). An existing admin requires
  `--reset-password`, which rotates the password, verifies the account and invalidates sessions.
- CLI actions write `admin_bootstrap` / `admin_password_reset` audit records with `ip:'local-cli'`.
- On a TTY the password prompt is hidden; piped input is intended for local automation and
  still never appears in process arguments.

## Contract interpretations / differences to note

These are intentional, documented choices where `COMMUNITY-API.md` leaves room:

1. Successful calls use HTTP 200, including registration (the contract's handler default),
   rather than 201.
2. Logout is idempotent/public; it still requires CSRF when a valid session is present.
3. Password recovery returns `{user,csrfToken}` and mints a replacement recovery code. Save the replacement privately.
4. Self-unverification by an admin is blocked (400); other admins can still be unverified.
5. Stored user records add `approvalStatus`, `ageBand`, `guardianConsent`, `verifiedAt/By`,
   `recoveryCodeHash/IssuedAt/UsedAt`, and `passwordChangedAt`. `publicUser` never exposes them.
6. `/api/config.community` is `"River Dell"` (string, per parent UI request) with
   `communityEnabled:true` as the boolean.
7. Production defaults for hosts, secure cookies and registration are stricter than the
   constructor defaults, as required for fail-closed deployment.
8. Core also exports server-side helpers for composition/CLI: `createStore`, `createUser`,
   `findUserByUsername`, `normalizeUsername`, `hashPassword`, `verifyPassword`,
   `validatePassword`, `issueRecoveryCode`, plus role/campus constants. These are not HTTP routes.
