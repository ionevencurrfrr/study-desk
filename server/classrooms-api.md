# Classrooms + schedule API

Owner: classrooms module (`server/classrooms.mjs`). Registered with `registerClassrooms(router)`.
All routes require a signed-in session. Unsafe methods use the core CSRF and same-origin rules.
List responses are `{items:[...]}`; object responses are `{item:{...}}`; errors are `{error:string}`.

Join codes are returned **only** to the verified teacher who owns the section. Students, parents,
admins and other teachers never receive `code`, even in list/detail responses or error text. A
teacher whose verification is pending or revoked receives `403` for class lists/details and never
sees class content or a code.

## Stored records

The module uses the shared SQLite document store (`store`) and owns four types.

### `classes`

```js
{
  id, teacherId, campus: 'rdhs'|'rdms', title, subject, period, term,
  code: 'ABCD2345', codeEnabled: true, archived: false,
  schedule: [{ days: [1,3], start: '09:00', end: '10:00' }], // weekdays 0=Sun..6=Sat
  timeZone: 'America/New_York',                              // IANA name
  exceptions: [
    { date: '2026-11-26', closed: true, note: 'Thanksgiving' },
    { date: '2026-12-11', closed: false, start: '10:00', end: '10:45' }
  ],
  createdAt, updatedAt?, codeRotatedAt?
}
```

`schedule` is teacher-entered section meeting times. It is **not** an official school bell
schedule: there are no default periods, room numbers or inferred times.

### `memberships`

Deterministic id `${classId}:${userId}`:

```js
{ id, classId, userId, status: 'pending'|'approved'|'removed', createdAt, decidedAt?, decidedBy?, approvedAt?, removedAt? }
```

### `classPosts`

```js
{ id, classId, authorId, kind: 'announcement'|'discussion', title, body, createdAt,
  deleted: false, deletedAt?, deletedBy? }
```

Posts are soft-deleted so moderation history survives. Deleted posts are omitted from the
normal post list.

### `postReports`

```js
{ id, classId, postId, reporterId, reason, details, status: 'open'|'reviewed'|'dismissed',
  createdAt, resolvedAt?, resolvedBy? }
```

`reporterId` is stored for duplicate prevention and is never returned by the API. Owner teachers
see the reported post and reason, not who reported it.

## Access rules

| Action | Who |
|---|---|
| Create/edit section, rotate/enable/disable code, decide enrollment, read reports | Verified owner teacher only |
| Disable code/rotate code/archive in a revoked-staff situation | Verified admin (safe subset; see below) |
| Get class detail, posts, roster; join discussions | Approved student member, verified owner teacher, verified admin |
| Post announcements | Verified owner teacher |
| Read pending/removed roster groups | Verified owner teacher or verified admin |
| Student roster view | Approved students; approved names only, pending/removed empty |
| Preview code / request join | Any signed-in student on the same campus |
| Now/Next schedule | Approved students, verified owner teachers |
| General classroom or schedule access | Never for parents |

Archived sections are invisible to students, cannot be joined by code and produce no schedule
events. The owner teacher can still read and restore them. Removing a membership revokes content
immediately; it does not undo the student's `verified` status.

Teacher approval of a student enrollment sets that student's `verified` flag (the teacher is
verified and owns the section), but every later request still checks the approved membership in
`access.mjs`. Verification alone grants no class access.

## Sections

### `POST /api/classes`

Teacher only, verified teacher only.

```json
{
  "title": "Algebra I", "subject": "Math", "period": "Period 2", "term": "2026-2027",
  "schedule": [{ "days": [1,3], "start": "09:00", "end": "10:00" }],
  "timeZone": "America/New_York",
  "exceptions": [{ "date": "2026-11-26", "closed": true, "note": "Thanksgiving" }]
}
```

`title`/`subject`/`period`/`term` required. `schedule`, `timeZone`, `exceptions` optional.
Campus is always the teacher's campus; arbitrary `teacherId`/`campus` fields are rejected.
Returns `{item: class}` including the generated 8-character join code, `codeEnabled: true`,
`pendingCount`, `approvedCount`.

### `GET /api/classes`

- Unverified/revoked teacher: `403`; no class content or code is disclosed.
- Verified teacher: own sections (including archived), codes included, `pendingCount`/`approvedCount`.
- Student: sections with a pending or approved membership, `membershipStatus`, never a code.
- Admin: all sections, `codeEnabled` and counts, never a code.
- Parent: `403`.

### `GET /api/classes/:id`

Approved students get `membershipStatus`; owner teachers also get counts and code. Admin reads are
code-free. Pending/removed/archived-student access is `403`.

### `PATCH /api/classes/:id`

Verified owner teacher: all fields `title`, `subject`, `period`, `term`, `schedule`, `timeZone`,
`exceptions`, `codeEnabled`, `archived`. `archived: true` also disables the code. Unknown fields are
`400`.

A verified admin may use the same route only with `codeEnabled: false` and/or `archived: true`.
Content edits, `codeEnabled: true`, and `archived: false` return `403`; the response never contains
`code`. This lets an administrator close a section owned by a revoked teacher without taking over
the class or learning its join code.

### `POST /api/classes/:id/code/rotate`

Verified owner teacher: returns `{item:{id,code,codeEnabled:true,codeRotatedAt}}`; the previous code
immediately stops working. Existing memberships are unchanged.

A verified admin may rotate in a revoked-staff situation. The admin response is
`{item:{id,codeEnabled:false,codeRotatedAt}}`: the old code is invalidated, the replacement is not
disclosed, and enrollment stays closed until a verified owner re-enables or rotates it.

## Enrollment

### `POST /api/classes/preview` — `{code}`

Student only. Returns minimal confirmation and nothing else:

```json
{"item":{"id":"...","campus":"rdhs","title":"Algebra I","subject":"Math",
  "period":"Period 2","term":"2026-2027","teacher":{"id":"...","displayName":"Ms. Rivera"},
  "membershipStatus":null}}
```

`membershipStatus` is `pending`/`approved` for the caller if a membership already exists.
Disabled/archived/unknown codes return `404` with a generic message; the API does not reveal which
condition failed. A valid code for the other campus returns the **same** `404` and body as an
unknown code, so preview cannot be used as a cross-campus code probe. Codes are case-insensitive.

### `POST /api/classes/join` — `{code}`

Student only, same campus required. Creates `pending` membership. Returns
`{item:{classId,className,status,teacher}}`; never a code or roster. Idempotent while pending.
A removed student gets `403` and must ask the teacher to reinstate them.

### `GET /api/classes/:id/roster`

Returns `{items:{pending,approved,removed,counts}}`.

- Owner teacher/admin: all groups with `{userId,displayName,verified,status,joinedAt,decidedAt}`.
- Approved student: only `approved`, same safe fields; `pending`/`removed` are empty.
- No usernames, password hashes, recovery data or absence information are exposed.

### `PATCH /api/classes/:id/memberships/:userId` — `{status:'approved'|'removed'}`

Owner teacher only. Approving may set the student's `verified` flag as described above. Removing
keeps the student verified but immediately revokes class access. Returns
`{item:{classId,userId,status,verified}}`. A teacher-owned/non-student membership returns `400`.

## Class conversations

### `GET /api/classes/:id/posts?limit=50`

`classAccess` required. Newest first, max 100. Each item:

```json
{"id":"...","classId":"...","kind":"discussion","title":"","body":"...",
 "author":{"id":"...","displayName":"Ana Lee","role":"student"},
 "isOwn":true,"canDelete":true,"reportedByMe":false,"deleted":false,"createdAt":"..."}
```

`canDelete` is true for the owner teacher, or for a discussion author. Deleted posts are omitted.

### `POST /api/classes/:id/posts`

`{kind:'announcement'|'discussion', title?, body}`. `kind` defaults to `discussion`.
Announcements require a title and are owner-teacher only. Body 1–4000 characters. Approved
students and the owner teacher may start discussions. Admins cannot post.

### `DELETE /api/classes/:id/posts/:postId`

Owner teacher may delete any post; a student may delete their own discussion. Announcements
always remain teacher-controlled. Soft-deletes and returns `{item:{id,classId,deleted:true,deletedAt}}`.

### `POST /api/classes/:id/posts/:postId/report`

`{reason:'harassment'|'spam'|'unsafe'|'off_topic'|'other', details?}`. Class members may report a
post they did not author. One open report per reporter/post (`409` on duplicate). Response omits
the reporter and post content: `{item:{id,classId,postId,status:'open',createdAt}}`.

### `GET /api/classes/:id/reports?status=open|reviewed|dismissed|all`

Owner teacher only. Returns reports with `{id,postId,reason,details,status,createdAt,resolvedAt,
post:{id,kind,title,body,deleted,createdAt,author:{id,displayName}}}`. Reporter identity is never
included.

### `PATCH /api/classes/:id/reports/:reportId`

Owner teacher only. `{status?:'reviewed'|'dismissed',removePost?}`. Setting `removePost:true` soft-deletes the reported
post in the same transaction. Returns the report status and whether the post is deleted.

## Schedule — `GET /api/schedule`

Approved students and verified owner teachers only; parents/admins receive `403`.

```json
{"item":{
  "asOf":"2026-12-04T14:30:00.000Z",
  "timeZone":"America/New_York",
  "date":"2026-12-04",
  "now":{"classId":"...","title":"Algebra I","subject":"Math","period":"Period 2",
    "teacher":{"id":"...","displayName":"Ms. Rivera"},
    "start":"09:00","end":"10:00","day":"2026-12-04",
    "timeZone":"America/New_York","status":"now"},
  "next":null,
  "today":[ /* all of today’s configured windows, each with status now|upcoming|ended */ ]
}}
```

- Built only from approved memberships (student) or owned sections (teacher) and the section's
  explicit `schedule`. There is no inferred timetable, official calendar sync, room, GPS,
  attendance, presence or peer-visible location.
- All-day scans are computed in the section's IANA `timeZone`, so DST changes are respected.
  Default zone is `America/New_York`.
- Date exceptions: `closed:true` removes that class's windows for the local date; a
  `start`/`end` exception replaces that date's windows with one modified window.
- `next` scans today plus the next 14 local days; `null` means no configured class in that horizon.
- `today` includes ended windows so the UI can show an honest “classes ended” state.
- Classes with an empty `schedule` contribute no events rather than guessed times.

## Errors and limits

- `400` invalid fields/schedules/exceptions/time zones or unknown fields.
- `401` no session (core).
- `403` wrong role/ownership/membership, unverified/revoked teacher class reads, cross-campus join,
  removed enrollment, admin content edits, admin code enable/unarchive, admin posting.
- `404` unknown class/post/report/code, archived or disabled code.
- `409` duplicate open report.
- Text limits: title 120, subject 80, period 40, term 40, body 4000, report details 300,
  exception note 120. Schedules max 12 windows; exceptions max 60; posts list max 100.

## Tests

`node --test server/classrooms.test.mjs` uses real HTTP, cookies, CSRF and a real SQLite file:
section creation, ownership/role negatives, pending/approve/remove/reinstate, code rotation and
disable, archived sections, announcement/discussion deletion, reports without reporter leakage,
schedule isolation, DST/next-day/exception calculation, validation, and persistence across a
server restart on the same database file. It also covers revoked/unverified teacher list, detail,
roster, post and report denials with no code disclosure; the verified-admin disable/rotate/archive
subset with no code in the response; and a cross-campus preview that is byte-identical to an unknown
code.
