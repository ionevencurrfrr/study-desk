# Web Push API and delivery contract

Status: **backend implemented and integrated into the real server entry point**.
This document describes the optional Web Push routes in `server/push.mjs`, their
registration in `server/app.mjs`, and the single push worker started by
`server/index.mjs`. The repository includes the frontend settings, manifest,
icons and service worker. It still does **not** claim that a real iPhone received
a notification, and it contains no deployment VAPID keys.

## What is implemented

- `registerPush(router, options?)` registers the HTTP API on the existing
  `createApp` router. `createCommunityApp({push})` calls it with the same
  `options.push` object used for the capability report and the worker.
  Authentication, host/origin checks and CSRF for mutations come from
  `server/core.mjs`.
- `startPushWorker(store, options?)` returns a `stop` function and runs an
  optional daily digest and extra-help alerts. `server/index.mjs` starts **exactly one** worker after
  the HTTP listener is up and drains an in-flight tick before closing SQLite on
  `SIGINT`, `SIGTERM` or a server error.
- Homework digests use the same permission-aware due-tomorrow source as in-app
  reminders: `dueTomorrowEntries()` in `server/homework.mjs`. Overdue attention
  uses the role-scoped `overdueAttentionEntries()` in the same module.
- `GET /api/push/attention` exposes authenticated, role-scoped counts/details;
  lockscreen payloads stay generic.
- Extra-help alerts reuse the same worker, enrollment, session and preference
  checks. The worker consumes `extraHelpNotifications(store, user, at)` from the
  optional `server/extra-help.mjs` module when present, delivers independently
  of the daily digest time inside 07:00–21:00 Eastern, and keeps lockscreens
  generic. A missing module is treated as no eligible notices; it never starts a
  second worker.
- `GET /api/config` reports `capabilities.push: true` because the optional
  channel is installed, and a separate `capabilities.pushConfigured` boolean.
  Installed is not delivery. `GET /api/push/config.configured` remains the
  authoritative delivery state.
- The static server serves `.webmanifest` as `application/manifest+json`, so the
  iPhone Home Screen manifest is installable with the correct media type.
- With no VAPID configuration, every push route honestly reports disabled,
  enrollment is refused, and the worker performs no delivery.
- Tests use real HTTP and SQLite with an injected synthetic transport. They do
  **not** contact Apple, FCM, Mozilla, APNs, or a phone.

## Configuration

The server uses VAPID keys. Only these variables are read:

```dotenv
VAPID_PUBLIC_KEY=<url-safe-base64 65-byte public key>
VAPID_PRIVATE_KEY=<url-safe-base64 32-byte private key>
VAPID_SUBJECT=mailto:push-operator@example.com
```

`VAPID_SUBJECT` must be an `https:` URL or a `mailto:` address. Localhost,
private IPs, userinfo and fragments are rejected as subjects.

Both exported functions also accept the same values directly:

```js
const pushOptions = {
  publicKey: process.env.VAPID_PUBLIC_KEY,
  privateKey: process.env.VAPID_PRIVATE_KEY,
  subject: process.env.VAPID_SUBJECT
};

registerPush(router, pushOptions);
const stopPush = startPushWorker(store, pushOptions);
```

Alternative shape: `{ vapidDetails: { publicKey, privateKey, subject } }` or
`{ vapid: { publicKey, privateKey, subject } }`.

Precedence rule: **if any VAPID option is supplied, environment variables are
not read at all.** This prevents an incomplete option set from silently mixing
with unrelated deployment keys. Pass the same configuration to both
`registerPush` and `startPushWorker`.

Configuration validity requires:

- a 65-byte uncompressed P-256 public key (87 URL-safe base64 characters),
- a 32-byte private key (43 URL-safe base64 characters),
- a key pair that actually matches,
- a valid `https:` or `mailto:` subject.

If any check fails, `GET /api/push/config` returns `configured: false`; it does
not throw or pretend delivery is available. The worker reads configuration when
it is started, so restart the worker after enabling or rotating keys.

`.env.example` intentionally ships `VAPID_PUBLIC_KEY=`, `VAPID_PRIVATE_KEY=` and
`VAPID_SUBJECT=` blank. Blank values are not a placeholder for real keys: they
keep the channel installed but non-delivering. An operator generates a pair with
their own tooling (for example the `web-push` CLI on a trusted machine), stores
it in the deployment secret manager rather than Git, sets all three variables,
and restarts the single server process. The app never generates keys at runtime.

### Integration in this repository

`server/app.mjs` owns composition and always installs the optional routes:

```js
const push = options.push ?? {}; // one object for routes + capability report
createApp({
  ...options,
  pushInstalled: true,
  pushConfigured: pushConfiguration(push).configured,
  register: [..., (router) => registerPush(router, push)]
});
```

`server/index.mjs` builds that same object from the environment and starts one
worker only after listening:

```js
const pushOptions = {
  publicKey: process.env.VAPID_PUBLIC_KEY ?? '',
  privateKey: process.env.VAPID_PRIVATE_KEY ?? '',
  subject: process.env.VAPID_SUBJECT ?? ''
};
const app = createCommunityApp({ ...config, push: pushOptions });

app.server.once('listening', () => {
  stopPush = startPushWorker(app.store, pushOptions);
});

// Shutdown: drain the current tick first, then close SQLite.
await stopPush?.();
await app.close();
```

Run exactly one worker per database. Delivery claims are durable in SQLite, but
the read-then-claim sequence is not a cross-process lock; multiple worker
processes on the same database are unsupported. Do not start a worker from
`createCommunityApp`, a request handler or a test harness that also starts the
entry point.

### Capability fields and frontend status

`GET /api/config` keeps the legacy `community: "River Dell"` string and the
legacy `capabilities.ai` / `capabilities.externalReminders` fields. It adds
`district: "River Dell School District"`, `brand: "StuddyBuddy · River Dell
School District"`, `capabilities.push` (the optional API/worker are installed)
and `capabilities.pushConfigured` (valid VAPID delivery is configured). A
non-community `createApp` still returns exactly the two legacy capability keys,
so older consumers keep working.

The frontend now implements the opt-in `overdue` control in
`NotificationSettings` and the authenticated attention panel that consumes
`GET /api/push/attention`; the Home Screen/service-worker pieces are present as
well. The parent UI wiring and theme are separate changes; this server document
only defines the contract they consume. No default is enabled by this backend,
and installing the UI does not configure delivery.

## HTTP API

### `GET /api/push/config`

Public. It contains no private key and may be called before sign-in.

```json
{
  "configured": true,
  "publicKey": "B...",
  "notice": "Push notifications are configured on this server. Delivery requires the server push worker to be running and still depends on browser permission, the device being online and the push service; a notification can be delayed or dropped."
}
```

If unconfigured:

```json
{
  "configured": false,
  "publicKey": null,
  "notice": "Push notifications are not configured on this server. In-app reminders still work, but no notification can be delivered until the operator sets VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT."
}
```

The UI should keep push controls disabled unless `configured` is true.

### `GET /api/push/preferences`

Requires a signed-in session. Returns only the permission flags and schedule;
no endpoint, key, user id or display name is returned.

```json
{
  "item": {
    "enabled": false,
    "homework": false,
    "overdue": false,
    "study": false,
    "extraHelp": false,
    "time": "19:00",
    "timezone": "America/New_York"
  }
}
```

Defaults are **off** for `enabled`, `homework`, `overdue`, `study` and
`extraHelp`. Default time is `19:00`. The timezone is fixed to
`America/New_York` (the school timezone). A client that only sends
`enabled: true` still receives nothing; the overdue and extra-help channels are
never enabled by default. `extraHelp` is available only to `student` and
`teacher` accounts; parents receive `400` when trying to opt in.

### `PATCH /api/push/preferences`

Requires a session and `x-csrf-token`. All fields are optional; at least one
supported field must be supplied.

```json
{
  "enabled": true,
  "homework": true,
  "overdue": true,
  "study": false,
  "extraHelp": true,
  "time": "07:30",
  "timezone": "America/New_York"
}
```

- `enabled`, `homework`, `overdue`, `study`, `extraHelp`: booleans only.
- `extraHelp: true` is refused for roles other than student and teacher.
- `time`: `HH:mm`, from `07:00` through `21:00` inclusive.
- `timezone`: only `America/New_York`.
- Response: `{ "item": { ...same shape as GET... } }`.
- Invalid values return `400`. Missing CSRF returns `403`; no session returns
  `401` (all from core).

Enabling a preference does not itself create a browser subscription. Conversely,
a stored subscription is not enough to deliver: `enabled` plus at least one of
`homework`/`overdue`/`study`/`extraHelp` must be true. `extraHelp` is independent
of the daily digest and its `time`.

### `GET /api/push/attention`

Requires a signed-in session. This is the authenticated detail source behind the
generic lockscreen digest. It never requires a push subscription and does not
change preferences. `dueTomorrow` uses the same permission-aware due-tomorrow
source as the digest. The `overdue` set is role-specific:

- **student**: only their own eligible personal and current-class overdue work;
- **parent**: only current approved linked-child class overdue work (never the
  child's personal planner);
- **verified teacher**: only current approved pupils in the teacher's own active
  classes, one overdue item per pupil/assignment;
- pending/removed memberships, revoked family links, archived classes, stale
  class owners, done/self-reported-complete work and received submissions are
  excluded;
- when `createdAt` and an enrollment timestamp exist, an **overdue** assignment
  created before that pupil's enrollment is excluded for that pupil (this avoids
  flagging a newly enrolled pupil for old work);

```json
{
  "item": {
    "date": "2026-12-04",
    "tomorrow": "2026-12-05",
    "timezone": "America/New_York",
    "overdue": {
      "count": 1,
      "label": "Needs checking",
      "notice": "In-app work past its due date with no submission recorded here. This is not a verified missing-schoolwork report.",
      "items": [
        {
          "homeworkId": "uuid",
          "kind": "class",
          "source": "teacher",
          "title": "Practice set",
          "subject": "Algebra",
          "dueDate": "2026-12-01",
          "dueTime": null,
          "dueStatus": "overdue",
          "classId": "uuid",
          "className": "Algebra 1",
          "childId": null,
          "childName": null,
          "studentId": null,
          "studentName": null,
          "status": "needs_checking"
        }
      ]
    },
    "dueTomorrow": {
      "count": 1,
      "label": "Due tomorrow",
      "items": [
        {
          "homeworkId": "uuid",
          "kind": "personal",
          "source": "personal",
          "title": "Read chapter 4",
          "subject": "English",
          "dueDate": "2026-12-05",
          "dueTime": null,
          "dueStatus": "tomorrow",
          "classId": null,
          "className": null,
          "childId": null,
          "childName": null,
          "studentId": null,
          "studentName": null,
          "status": "due_tomorrow"
        }
      ]
    },
    "total": 2,
    "notice": "Counts use in-app records only. No inference is made from app activity, and a missing in-app submission is not proof of missing schoolwork."
  }
}
```

`childId`/`childName` are populated only for a parent viewing their linked
child; `studentId`/`studentName` only for a teacher viewing a pupil. Items
contain no instructions, submission text, grades, feedback or app-activity
fields. `overdue` is labeled **Needs checking** precisely because it means "no
submission is recorded here", not "the school verified this work missing".

### `POST /api/push/subscriptions`

Requires a session and `x-csrf-token`. Body is the browser's
`PushSubscription.toJSON()` shape:

```json
{
  "endpoint": "https://web.push.apple.com/...",
  "expirationTime": null,
  "keys": {
    "p256dh": "<87 url-safe base64 characters>",
    "auth": "<22 url-safe base64 characters>"
  }
}
```

`expirationTime` is ignored. `keys` are required; payload encryption and VAPID
authentication need both values.

Success: `200 { "ok": true }`. The response never echoes the endpoint or keys.

Errors:

- `400` malformed/unsupported endpoint or invalid keys.
- `401` no live session.
- `403` missing/invalid CSRF (core).
- `409` push is not configured on the server.
- `409` the user already has five registered devices.

The subscription is bound to the authenticated user **and the exact current
session id** (the SHA-256 of the session cookie, matching how core stores
sessions). Logging out, rotating sessions by signing in again, or session
expiry makes that subscription ineligible for sends. The browser must re-subscribe
after establishing a new session, which also refreshes the binding; merely
having a browser-level `PushSubscription` is not enough. The frontend should
re-POST an existing subscription on app bootstrap after login (the provided UI
does this when the user presses "Turn on notifications").

Re-posting the **same endpoint** updates that device instead of adding a row.
If the endpoint was previously enrolled by a different account, the old row and
all of its per-day delivery claims are deleted and a new record is created. This
prevents a shared browser from inheriting another user's digest content or
same-day dedupe state.

### `DELETE /api/push/subscriptions`

Requires a session and `x-csrf-token`.

```json
{ "endpoint": "https://web.push.apple.com/..." }
```

Returns `200 { "ok": true }` even when the endpoint is unknown or belongs to
another account; it never reveals ownership. A malformed or non-approved
endpoint returns `400`. Successful deletion also removes that device's delivery
claims.

## Endpoint security

Enrollment and every send revalidate the endpoint. Only these exact hostnames
are accepted, over `https:`:

- `web.push.apple.com`
- `fcm.googleapis.com`
- `updates.push.services.mozilla.com`

Rejected before storage or network use:

- `http:` or any non-HTTPS scheme, `file:`, malformed URLs;
- explicit non-443 ports (`:443` is normalised away and accepted);
- URL userinfo (`https://user:pass@...` or `https://host@evil...`);
- fragments;
- any other hostname, subdomains, suffix tricks and lookalike domains;
- localhost, `.local`/`.localhost`, loopback, private and link-local IPs;
- empty/root paths and endpoints over 2048 characters;
- `p256dh` not 65 decoded bytes / not an uncompressed EC point, or `auth` not 16
  decoded bytes; padded or standard-base64 (`+`, `/`, `=`) keys are rejected.

Stored endpoints are revalidated at send time, so a tampered database row cannot
turn the worker into an SSRF client; the row is removed instead. Raw endpoints,
paths, subscription keys and VAPID private material are never logged or returned
by an API.

DNS resolution is not used to re-check the approved hostnames. The exact
allowlist of first-party push services is the SSRF boundary; do not add wildcard
or user-controlled host allowlists.

## Daily digest behavior

The worker checks once per `intervalMs` (default 60 seconds) and sends at most
one notification per device per America/New_York calendar day.

- A user's chosen `time` defines a **30-minute window** starting at that minute
  (`07:00` means `07:00:00` through `07:29:59` local time). Outside the window,
  nothing is sent. A server that starts at 09:00 for a 07:00 preference does
  **not** catch up; the next opportunity is the following day.
- The payload is intentionally generic and contains **no counts, names, class,
  grade or assignment text**:

```json
{
  "title": "StuddyBuddy",
  "kind": "homework",
  "body": "A homework reminder is ready. Open StuddyBuddy to see what needs checking.",
  "tag": "study-digest-2026-12-04",
  "url": "/",
  "date": "2026-12-04",
  "timestamp": "2026-12-04T12:00:00.000Z"
}
```

  `kind` is only `"homework"` or `"study"`. The bundled service worker uses it
  to choose fixed generic lockscreen text and does not trust the body. Neither
  the payload nor lockscreen text carries scoped counts, display names,
  usernames, child names, class names, assignment titles, subject names,
  instructions, submission text, grades or feedback. Counts and details are
  available only from authenticated `GET /api/push/attention` after login.

- One notification combines every enabled reason for that user/device. It is
  sent if at least one of these is true:
  - `homework: true` and `dueTomorrowEntries(store, user)` returns unfinished
    work due tomorrow under current permissions;
  - `overdue: true` and `overdueAttentionEntries(store, user)` returns eligible
    overdue work under the role scope above;
  - `study: true` (generic encouragement, independent of either count).
- `overdue` is opt-in and defaults to **false**. It never turns on merely
  because a user has an account, app activity or an existing subscription.
- `homework` due-tomorrow permission rules remain: personal work owned by the
  user, current approved class work with a current owner teacher, or current
  approved linked-child class work for a verified parent. Revoked memberships,
  archived classes, unverified teachers, revoked family links and
  done/submitted work produce no homework digest.
- `overdue` uses only in-app due dates and recorded done/received-submission
  state. It does not infer "falling behind" from app usage, attendance, grades
  or missing activity, and it does not claim the school verified work missing.
- `study: true` is independent: it sends a generic encouragement even when both
  work counts are zero, and does not expose whether work exists.
- With `homework: false`, `overdue: false`, `study: false` and qualifying work,
  nothing is sent. `enabled: false` sends nothing.
- The transport is called once per device for the combined digest, never once
  per assignment or pupil.

### Extra-help alerts

Extra-help delivery is an optional second use of the same worker, not a second
worker. It never changes the daily digest behavior above.

- It requires `enabled: true`, `extraHelp: true`, a current subscription for the
  exact enrolling session, and a current `student` or `teacher` account. Parents
  do not use this channel.
- The worker calls `extraHelpNotifications(store, user, at)` from
  `server/extra-help.mjs` when that module is present. The domain export owns
  role, verification, membership, ownership and class-access checks and returns
  only currently eligible notices. If the module is absent or throws, no
  extra-help alert is sent; in-app notices are unaffected.
- Delivery is independent of `time` and the 30-minute digest window. Alerts may
  be sent only from **07:00 through 21:00** Eastern (inclusive). A notice whose
  `expiresAt` is not after the tick time is never sent, so a reminder cannot
  arrive after its session starts.
- Eligibility is re-read and the active session, role and current preference row
  are rechecked immediately before each network send. Cancelling, rescheduling,
  withdrawing, losing membership, signing out or opting out therefore stops the
  send; a rescheduled session gets a new notice id/version and can produce a new
  alert without resending the old one.
- The lockscreen payload is generic and contains no student or teacher names,
  class/course names, room numbers, RSVP counts or roster details:

```json
{
  "title": "Extra help update",
  "body": "Open StuddyBuddy for details.",
  "kind": "extra-help",
  "tag": "extra-help-<opaque hash>",
  "url": "/",
  "timestamp": "2026-12-04T20:30:00.000Z"
}
```

- One alert is attempted per device per notice. The claim is keyed by
  subscription id plus a hash of the notice id; the raw notice id and notice
  text are not stored in the delivery row.
- The bundled service worker recognises only the fixed `extra-help` kind. It
  displays the fixed title/body above and accepts a payload tag only when it is
  an opaque `[A-Za-z0-9_-]` value; anything else falls back to the shared
  reminder tag. It never renders payload title/body text.
- Send work is bounded per tick: at most 20 extra-help transport attempts and
  100 candidate users by default. The cap is configurable only through the
  worker option below. Digest sends keep their existing one-per-device-per-day
  bound.
- With no VAPID keys, the worker returns before consulting the extra-help source,
  so there is **zero** external delivery and no claims are written.

### Dedupe, retries and cleanup

Before any network call, the worker writes a durable `pushDeliveries` claim.
Digest claims are keyed by subscription id + local date; extra-help claims are
keyed by subscription id + notice id hash. This is why:

- a second tick, a worker restart, or a crash after the push service accepted a
  request cannot send a duplicate digest that day or a duplicate extra-help alert
  for the same notice;
- a crash **before** the network call can lose that day's digest or that notice.
  This is preferred over risking a duplicate lockscreen alert;
- no failure is retried blindly the same day. A later day is a new digest; an
  extra-help notice is not retried unless the domain later returns a distinct
  notice id (for example after rescheduling).

A successful 2xx response marks the claim `sent`. A 403 or 410 from the push
service means the browser unsubscribed or the endpoint is invalid: that
subscription and all of its claims are deleted immediately. Other failures are
recorded as `failed` (or `failed-ambiguous` for the worker's bounded timeout) and
the device is retained for a future digest, not retried for that digest day or
that extra-help notice.

Digest claims are pruned after 30 days. Extra-help claims are pruned after the
notice expiry plus one day (falling back to seven days for a malformed expiry),
or immediately when their subscription is deleted.

Transport calls are attempted with a bounded timeout: `sendTimeoutMs` defaults
to 10,000 ms and is clamped to 10–30,000 ms. The same value is passed to
`web-push` as its socket timeout and enforced around the returned promise. TTL is
one hour and a per-day `topic` lets the push service coalesce duplicates.

### Storage bounds

- `pushPreferences`: one row per user, including the opt-in `overdue` and
  `extraHelp` flags.
- `pushSubscriptions`: at most **5** rows per user. Each row stores the endpoint,
  validated keys, user id, hashed session id, endpoint hash and timestamps.
- `pushDeliveries`: one digest claim per device per day and one extra-help claim
  per device per eligible notice. Claims contain no endpoint, notice id, notice
  text or other message content. They are pruned by the retention rules above
  and whenever their subscription is deleted.

## Programmatic worker options

```js
const stop = startPushWorker(store, {
  // VAPID values described above, plus:
  sendNotification: async (subscription, payload, options) => ({ statusCode: 201 }),
  now: () => new Date('2026-12-04T12:00:00.000Z'),
  intervalMs: 60_000,  // 0 disables the interval; tests use runOnce()
  runOnStart: true,    // default; a no-op outside the window/dedupe
  sendTimeoutMs: 10_000,
  maxExtraHelpSendsPerTick: 20,
  extraHelpNotifications: async (store, user, at) => [],
  logger: { warn() {} }
});
```

`sendNotification` is a test/operations injection point. The default is
`web-push`'s real `sendNotification`; tests pass a synthetic transport.
`extraHelpNotifications` is also an injection point: when omitted the worker
lazily imports `server/extra-help.mjs` and calls its real export; tests pass a
synthetic source and never contact a provider. `maxExtraHelpSendsPerTick` is
clamped to 1–50. `stop()` clears the interval and returns a bounded promise that
drains an in-flight tick, including any in-flight extra-help send; there is still
exactly one worker.

## Delivery limitations and non-claims

- This repository has **not** delivered a notification to a real iPhone. The
  tests prove server mechanics only.
- Real iOS delivery needs iOS 16.4+ (or a current equivalent), the site added to
  the Home Screen as a web app, HTTPS, the user granting notification
  permission, a served service worker with a `push` handler, a meaningful
  `notificationclick` handler, and correctly typed manifest. The repository now
  includes those frontend pieces, but this document still makes no claim about
  an actual device notification.
- The push service may delay, coalesce or drop a message. Web Push provides no
  read receipt and no guarantee that a lockscreen notification was displayed.
- A browser may rotate or invalidate its endpoint at any time. The next successful
  `POST /api/push/subscriptions` refreshes it; a 403/410 cleans up automatically.
- Signing out or session expiry intentionally stops delivery until the browser
  re-subscribes. This is a privacy property, not a delivery bug.
- Without VAPID keys there is no delivery path at all. In-app reminders continue
  to work independently.
- The `overdue` channel counts in-app records only. It is not a verified
  missing-schoolwork report, a grade, an attendance record, or an inference
  from app activity. A parent or teacher must check the underlying work.
- No deployment keys, commits, pushes, or live notifications are part of this
  change. Operators generate and store their own VAPID keys outside the repo.

## Deployment notes

- The Docker runtime stage installs production dependencies from
  `package-lock.json` (`npm ci --omit=dev`). Copying only `dist/` and `server/`
  is not sufficient because `server/push.mjs` imports the runtime `web-push`
  package; an image without it fails at startup.
- The image runs one `node server/index.mjs` process. That entry point starts
  one worker after listening and drains it on shutdown. Do not scale the same
  SQLite database to multiple replicas.
- `.env.example` contains blank VAPID values. Supply real values through the
  deployment's secret mechanism and restart. Never bake keys into the image.
- `GET /api/config.capabilities.pushConfigured` and
  `GET /api/push/config.configured` must both be `true` before enrollment can
  succeed. `push: true` alone only means the optional API is installed.

## Tests

```sh
node --test --test-concurrency=1 server/push.test.mjs server/push-integration.test.mjs
```

The backend suite uses real HTTP against `createApp`, real SQLite databases, and
a synthetic `sendNotification`. It also builds one encrypted request locally with
the installed `web-push` library (no network) to prove the validated VAPID pair,
browser keys and option names are accepted. It covers config absence,
env/options precedence, defaults, CSRF/session auth, endpoint and key validation,
per-user bounds, session logout/expiry, cross-user re-enrollment, privacy of
payloads, daily dedupe across worker restarts, stale-window behavior, 403/410
cleanup, bounded timeouts and log secrecy. Role tests cover student-only tasks,
approved linked-child class work for parents, own-class approved pupils for
verified teachers, completed/submitted suppression, removed memberships,
revoked links, pre-enrollment assignments, other-family/other-class exclusion,
the opt-in `overdue` default, and one combined digest. Extra-help coverage uses
a synthetic domain source and transport: default-off and parent-role refusal,
student/teacher opt-in, independence from the digest time, 07:00–21:00 window,
notice expiry, source/preference/session/role/membership revalidation before
each send, rescheduled notice versions, per-device/per-notice dedupe across ticks
and restarts, generic payload privacy, bounded attempts, ambiguous-send
non-retry, 403/410 cleanup, drain of an in-flight extra-help send, and zero
source/transport work without VAPID keys. Frontend tests cover the extra-help
preference in normalization, subscribe/save paths, opt-in/on-state logic,
role-specific visibility, and the bundled service worker's generic extra-help
title/body and tag sanitization. A conditional test consumes the real
`extraHelpNotifications` export when `server/extra-help.mjs` exists; it is
skipped in a checkout without that sibling module.

The integration suite composes the real `createCommunityApp`, checks the push
routes are mounted ahead of the 404, verifies public config and session/CSRF
defaults, confirms the manifest media type, proves blank keys cannot deliver,
checks the capability split, and proves `stop()` waits for an in-flight tick
before the store is closed. It never contacts a push service or uses real
operator keys.
