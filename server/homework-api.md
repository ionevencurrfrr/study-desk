# Homework, family links and reminders API

Owner: homework module (`server/homework.mjs`). Register with `registerHomework(router)`.
All routes require a signed-in session. Unsafe methods use the core CSRF token and same-origin
checks. List responses are `{items:[...]}`, object responses are `{item:{...}}`, errors are
`{error:string}`.

## Stored record types

The module owns these SQLite document types. `users`, `sessions`, `classes` and `memberships` are
core/classroom-owned and are only read here.

### `homework`

Used for both a private personal task and a teacher-issued class assignment. The school overview
should read this type; `kind` and `source` identify where the work came from.

```js
{
  id,                          // UUID
  kind: 'personal'|'class',
  source: 'personal'|'teacher',// parent suggestions are not teacher work
  ownerId,                     // personal owner OR assignment teacher
  classId: null|string,        // class assignments only
  title, subject, instructions,
  dueDate: 'YYYY-MM-DD',       // calendar date in America/New_York for filters
  dueTime: null|'HH:mm',       // optional 24-hour local time
  createdAt, updatedAt
}
```

Personal records never carry another student's state and never appear in parent views. A class
assignment is authored only by the verified teacher who owns the class. A student sees it only
while an approved `memberships` record exists for that class; pending, removed, archived-class and
other-campus students do not.

### `homeworkStates`

Separate student state. The `id` is deterministic: `${homeworkId}:${userId}`.

```js
{
  id, homeworkId, userId,
  done: boolean, doneAt: null|ISO,             // student self-report only
  submissionText: string, submittedAt: null|ISO,
  submissionRevision: number,                  // increments on each resubmission
  feedback: [{ id, text, teacherId, teacherName, createdAt }],
  createdAt, updatedAt
}
```

These three facts are independent. Marking done never creates a submission; a received submission
never marks work done; teacher feedback changes neither. A completion/timer/checklist never
submits automatically. Only an approved student member can change their own done state or submit.

### `familyLinks`

The shared access helper `linkedChild(store,parent,childId)` reads this type and requires
`status:'approved'` plus a verified parent. Homework owns the request/approval/revocation flow.

```js
{
  id,
  parentId, childId,             // childId is null for an unmatched pending request
  status: 'pending'|'approved'|'revoked',
  relationship,                 // parent-supplied, not proof of guardianship
  requestedUsername,            // normalized handle the parent supplied; not proof it exists
  requestedAt, requestedBy,
  approvedAt: null|ISO, approvedBy: null|userId,
  revokedAt: null|ISO, revokedBy: null|userId
}
```

A parent can request a link by exact child username but can never claim themselves or approve their
own request. Unknown usernames and existing non-student usernames create a neutral unmatched
`pending` row with `childId:null`; they are never rejected with a distinct "not found" response.
A **verified admin** approval is required. That
approval also sets the parent account to `verified:true` with `approvalStatus:'approved'`,
`verifiedAt` and `verifiedBy`, because `access.mjs` will not grant a link to an unverified parent.
An admin cannot approve or revoke a link naming their own account. Admin-driven revocation through
`PATCH /api/family/requests/:id` and family/self revocation through `DELETE /api/family/links/:id`
take effect on the next request; no cached access exists.

Each parent may hold at most **5** live `pending` requests. The cap counts matched and unmatched
requests; a parent can withdraw one with `DELETE /api/family/links/:id`. Unmatched rows can be
revoked but not approved (`409`), because approval requires a real child account.

### Family link DTO

`linkView` is viewer-aware:

```js
{
  id, parentId, childId, status, relationship, requestedAt,
  approvedAt, approvedBy, revokedAt, revokedBy,
  targetLabel,                  // normalized username supplied by the parent; null for students
  parent: { id, username, displayName, role, campus, verified } | null,
  child:  { id, username, displayName, role, campus, verified } | null
}
```

- A parent's **pending** request always returns `child:null`, `childId:null` and `targetLabel` equal
  to the handle they supplied. A real student, a non-student account and a nonexistent username
  produce the same status and shape, so the receipt does not confirm existence.
- A **verified admin** reviewing requests sees the safe parent profile and, when matched, the safe
  child profile. An unmatched row has `child:null`.
- An **approved, currently linked parent** sees the child's safe profile. A revoked link or an
  unverified parent does not expose the child; child homework/quiz routes still separately require
  the child account to be active.
- A student sees the parent profile on links naming them; `targetLabel` is not returned.
- No password hash, recovery material, age band, consent record or private note is ever included.

### `reminderPreferences`

Deterministic id = user id.

```js
{
  id: userId, userId,
  inAppDueTomorrow: boolean,   // default false
  digestTime: 'HH:mm',         // default '19:00', stored UI preference; no background job
  timezone: 'America/New_York',
  createdAt, updatedAt
}
```

Only in-app reminders exist. Email, push and SMS are reported unavailable and cannot be enabled.
No background job, browser timer or provider claim is made. The due endpoint re-evaluates the live
homework state on every read, so completed, submitted, deleted or rescheduled work cannot produce a
stale reminder.

### `familyQuizAttempts`

```js
{ id, parentId, childId, setId, correct, total, createdAt }
```

Parent quiz attempts are recorded for the parent's own review. They never write `practiceEvents`,
student scores or leaderboard points.

## Date semantics

`dueDate` is a date-only `YYYY-MM-DD` value. Valid date strings are checked by round-trip, so
`2026-02-30` is rejected. Server "today" is `schoolDate()` in `America/New_York`; day arithmetic is
UTC-based and safe across DST. Derived `dueStatus` and filters are:

| Filter | Meaning |
|---|---|
| `today` | `dueDate === today` |
| `tomorrow` | `dueDate === today + 1` |
| `upcoming` | `dueDate > today + 1` |
| `overdue` | `dueDate < today` |
| `all` | no date filter |

The API never invents class meeting times, bell schedules or official attendance.

## Homework routes

### `GET /api/homework`

Query: `view` (or `filter`/`due`) = `all|today|tomorrow|upcoming|overdue`, optional `classId`.

Returns personal tasks owned by the caller plus class assignments they may see:

| Viewer | Sees |
|---|---|
| Student | own personal tasks; class assignments only for approved memberships |
| Teacher | own personal tasks; class assignments they authored |
| Parent | own personal tasks only (linked-child work uses the family routes) |
| Admin | own personal tasks; all class assignments (no other user's personal tasks) |

Each item includes `done`, `submitted`, `submittedAt`, `submission`, `feedback`, `dueStatus`,
`className`, `canMarkDone`, `canSubmit`, `canReview` and `canEdit`. `source` is `personal` or
`teacher`.

### `POST /api/homework`

Any signed-in account creates a private personal task.

```json
{ "title":"Read chapter 4", "subject":"Biology", "instructions":"Pages 40-52", "dueDate":"2026-12-05", "dueTime":"19:30" }
```

`title` and `dueDate` are required. `subject`, `instructions` and `dueTime` are optional. A
`classId` here is `400`; class work uses the assignment route.

### `POST /api/homework/assignments`

Verified teacher who owns the class only.

```json
{ "classId":"...", "title":"Cell lab", "subject":"Biology", "instructions":"...", "dueDate":"2026-12-08", "dueTime":"09:00" }
```

Students, parents, admins, unverified teachers and other teachers receive `403`. Archived classes
are refused.

### `GET /api/homework/:id`

Owner, approved class member, owner teacher or verified admin. Everyone else gets `404` (including
parents; they use the family child route). Returns the same item shape as the list.

### `PATCH /api/homework/:id`

Personal owner, or the verified assignment teacher. Allowed fields: `title`, `subject`,
`instructions`, `dueDate`, `dueTime` (`null` clears the time). A student cannot edit a class
assignment. Changing a due date changes future reminder evaluation immediately.

### `DELETE /api/homework/:id`

Personal owner or assignment teacher. Deletes the record and all of its student states, so stale
reminders and feedback cannot survive.

### `PATCH /api/homework/:id/state`

```json
{ "done": true }
```

Personal owner or approved class student. `done` must be boolean. Returns the item with separate
`done`/`doneAt` and any existing submission/feedback untouched.

### `POST /api/homework/:id/submissions`

Approved student member, class assignments only.

```json
{ "text": "My answers..." }
```

Stores/updates the received text submission and `submittedAt`, increments `submissionRevision`, and
does **not** set `done`. Personal tasks return `400`. The teacher does not receive a notification
outside the app.

### `GET /api/homework/:id/submissions`

- Approved student: only their own submission state (`{items:[...]}`; empty before submitting).
- Verified assignment teacher or verified admin: student states with a self-reported done flag,
  received submission, or feedback, including each student's public DTO.
- Other users: `404`/`403`.

### `POST /api/homework/:id/feedback`

Verified assignment teacher only.

```json
{ "studentId":"...", "text":"Add the diagram for question 6." }
```

The target must be an approved member of the class. Feedback is appended with author and timestamp;
it changes neither done nor submitted. A student cannot write feedback, and a parent cannot read or
write feedback through this route.

### `POST /api/homework/:id/breakdown`

Returns a deterministic checklist derived from the assignment title, subject and instruction
sentences. No model, network call or answer key is used.

```json
{
  "item": {
    "homeworkId": "...",
    "steps": [{ "id":"step-1", "text":"Read the assignment: Cell lab." }],
    "method": "rules",
    "label": "Checklist (not AI)",
    "notice": "Generated from the assignment text with fixed rules, not AI..."
  }
}
```

Same record -> same steps. Access is the normal homework view (owner, class member, owner teacher,
admin); a parent's permitted homework view does not grant tutor/checklist access.

## Family routes

### `POST /api/family/requests`

Parent only.

```json
{ "childUsername":"ana.lee", "relationship":"Parent" }
```

Creates a `pending` link. Self-claim is `400`; a real or non-student username receives the same
neutral `pending` receipt (`404` is never used to signal that an account is missing); a pending
or approved duplicate is `409`; more than five live pending requests is `429`. The response is the
same neutral pending receipt for a real student, a non-student account and a nonexistent username:
`child`/`childId` are `null` and `targetLabel` is the normalized handle supplied. Invalid
username-shaped input is `400`. This does not prove guardianship; a verified admin must decide.

### `GET /api/family/requests`

Query: optional `status=pending|approved|revoked`.

- Verified admin: all requests. Matched requests include the safe child profile; unmatched requests
  include only `targetLabel` and `child:null`.
- Parent: own requests. Pending rows never include the child profile or a matching child id.
- Student/teacher: `403`.

### `PATCH /api/family/requests/:id`

Verified admin only.

```json
{ "status": "approved" }
```

`approved` only from `pending`; `revoked` may revoke a pending or approved link. Self-approval is
`400`. Approving verifies an unverified parent account as described above. Returns the link with
`parent`, `child`, `targetLabel`, `approvedBy`/`revokedBy` and timestamps. Approving an unmatched
row (no child account) is `409`.

### `GET /api/family/links`

Verified admin: all links. Parent: own links. Student: links naming them, so a child can see the
guardian relationship. Optional `status` filter. Uses the viewer-aware link DTO above, so a pending
parent still sees no child profile.

### `DELETE /api/family/links/:id`

The parent, the named child, or a verified admin may revoke. Immediate effect:
`linkedChild()` returns false, child homework/quiz routes return `403`, and due reminders no longer
include that child.

### `GET /api/family/children`

Parent only. Returns only approved links for a verified parent:

```json
{ "items": [{ "linkId":"...", "linkedAt":"...", "child": { "id":"...", "displayName":"..." } }] }
```

### `GET /api/family/children/:childId/homework`

Requires an approved link. Optional `view` filter. Returns **class assignments only** from classes
where the child has an approved membership **and** the child's account is still verified, the class
is not archived, and the assignment owner is still the verified class teacher. Each item exposes
title, subject, instructions, due
date/time/status, class name, the child's `done`, received submission text/time, and teacher
feedback. Personal homework, private notes and peer messages are never included.

Every read re-evaluates the live `familyLinks`, child account, membership, class and assignment
owner; a stale approved membership row is not enough. A revoked child account returns `403` for the
family child routes; removed membership, archived class or revoked owner makes the assignment
invisible and its detail `404`.

### `GET /api/family/children/:childId/homework/:homeworkId`

Same authorization; a personal task or an assignment outside the child's approved classes is
`404`.

### `GET /api/family/children/:childId/quiz-sets`

Permitted sets only:

- published class sets for the child's approved, non-archived classes;
- sets explicitly shared with the child;
- sets explicitly shared with the parent;
- sets owned by the parent.

Unpublished class sets and anything marked `draft:true`/`status:'draft'` are excluded. Returns
summaries with `keysIncluded:true`, never cards at this level.

A direct share is revalidated on every read: the child must still be a verified approved student,
the parent must be verified, the set owner must still be verified/eligible, the share row must still
exist, and neither side may be blocked with the owner. A stale share row alone grants nothing. A
class set shared directly still obeys the published/class/owner checks and can never reveal a draft.

### `GET /api/family/children/:childId/quiz-sets/:setId`

Returns the permitted set with cards including `answer` keys for the parent, labelled
`keyLabel:'Parent-view answer key'`. Draft/unpublished class keys return `404`.

### `POST /api/family/children/:childId/quiz-sets/:setId/check`

```json
{ "answers": [{ "cardId":"card-1", "answer":"4" }] }
```

Scores against the permitted set, returns `score:{correct,total}`, per-card results including the
expected answer, and records a `familyQuizAttempts` row for the parent. It does not write a
`practiceEvent` or affect the child's class/leaderboard results.

## Reminder routes

### `GET /api/reminders/preferences`

Returns `{item:preferences, delivery}`. Defaults: `inAppDueTomorrow:false`, `digestTime:'19:00'`,
`timezone:'America/New_York'`. `delivery` always reports `email:false`, `push:false`, `sms:false`,
`available:false` with an honest note.

### `PATCH /api/reminders/preferences`

```json
{ "inAppDueTomorrow": true, "digestTime": "18:30", "timezone": "America/New_York" }
```

Stores real preferences in SQLite. `email`, `push`, `sms` or `externalDelivery` set to `true` is
`400`; no transport is faked. Invalid time/timezone is `400`. The school timezone is the only
accepted value because class deadlines use it.

### `GET /api/reminders/due`

Returns in-app due-tomorrow work only when `inAppDueTomorrow` is enabled.

```json
{
  "items": [{
    "homeworkId":"...", "title":"...", "subject":"...", "dueDate":"2026-12-05",
    "dueTime":"09:00", "kind":"class", "source":"teacher", "className":"Biology 2",
    "childId":null, "childName":null, "done":false, "submitted":false
  }],
  "meta": {
    "date":"2026-12-05", "timezone":"America/New_York", "enabled":true, "digestTime":"19:00",
    "externalDelivery": { "inApp":true, "email":false, "push":false, "sms":false },
    "notice":"In-app reminders appear only while this app is open..."
  }
}
```

Students see their own unfinished personal tasks and approved-class assignments. Verified linked
parents see only their children's unfinished class assignments, tagged with `childId`/`childName`;
personal homework is excluded. Done or received-submitted work is suppressed. Work due today,
overdue or later is not a "due tomorrow" reminder. There is no email/push job and no simulated
delivery.

## Regression coverage

`node --test server/homework.test.mjs` uses real HTTP and SQLite. Family/privacy regressions cover:
neutral pending receipts for real, non-student and nonexistent usernames; no child profile or child
id before approval while admins see safe review profiles; the five-pending per-parent bound and
withdrawal; viewer-aware link DTOs; live child/membership/class/assignment-owner revalidation; and
direct-share expiry after a block, share deletion, child revocation or owner revocation, including a
class draft shared directly with a child.
