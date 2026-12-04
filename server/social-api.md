# Social API — peers, messages, blocks, reports, class leaderboard

Implemented by `server/social.mjs` (`registerSocial`) and `src/community/PeersPanel.tsx`.
All routes require a signed-in session; unsafe methods require the core CSRF token
and same-origin request exactly like every other community route. Paths are
relative to the community server and start with `/api`.

List responses are `{items:[...]}`. Errors are `{error:string}` with the HTTP
status shown below where it matters.

## Identity and eligibility

- Peer invitations, messages, blocks and the leaderboard require a **verified
  student** with a **current approved class membership** (`access.mjs`
  `isApprovedStudent`). A signup alone, a campus value or a pending membership
  is never enough.
- Inviting also requires both students to be approved members of the same
  non-archived class. Removing either membership, moving one student to a
  different class, or archiving the shared class revokes messaging and peer
  access on the next request.
- There is **no student directory or username search**. A connection starts by
  entering the other student's exact username. Responses never reveal whether a
  blocked or ineligible account exists.
- Peer DTOs contain only `{id, displayName}`. Usernames, campus, role, email and
  adult contact details are never included in peer/message/report/leaderboard
  payloads.
- Adults (teacher, parent, admin) cannot open a direct message with a student,
  and students cannot open one with an adult.
- Live presence, official attendance, recordings, study-room discovery and
  public student listings are intentionally absent.

## Peers

| Method | Path | Body / query | Result |
| --- | --- | --- | --- |
| GET | `/api/peers` | — | Accepted peers: `{id, displayName, since, unreadCount}` |
| GET | `/api/peers/requests` | — | Pending invitations in both directions: `{id, status:'pending', direction:'incoming'\|'outgoing', createdAt, peer}` |
| POST | `/api/peers/invites` | `{username}` exact, trimmed, case-insensitive username | `{item:{id, status:'pending', direction:'outgoing', createdAt, peer}}` |
| POST | `/api/peers/requests/:id/accept` | `{}` | `{item:{id, displayName}}` (the inviter) |
| POST | `/api/peers/requests/:id/decline` | `{}` | `{item:{id, status:'declined'}}` |
| DELETE | `/api/peers/connections/:peerId` | — | `{item:{id, removed:true}}` |

Rules:

- A connection is `{id, fromId, toId, status:'pending'|'accepted'|'declined', createdAt, respondedAt}`.
  The id is deterministic for the pair; only one pair record exists.
- Both people act: the recipient must accept. Creating a reverse invitation does
  not auto-accept a declined one; the person who was declined cannot immediately
  re-invite the same person.
- Declining is final for that direction. The other person may invite later.
- `arePeers(store,a,b)` is exported for study/challenge/share revocation. It
  returns true only for an accepted connection, no block in either direction,
  and two currently approved students who share a **current approved,
  non-archived class**. Being approved in two unrelated classes is not enough.
  Pass user ids or user objects; current records are re-read from the store.
  Challenges must call this before creating a challenge and again before
  accepting/playing it. Study must reuse it (or equivalent shared relationship
  logic) when deciding whether a named share still exists after a class change
  or block.

Neutral errors:

- `404 No eligible student found. Check the exact username.` — unknown username,
  wrong role/verification/membership, no shared class, already blocked, or a
  block in either direction. The same response avoids confirming a block.
- `409` — already peers, invitation pending, or a declined invitation that the
  same person cannot resend immediately.
- `403` — caller is not a verified approved student, or the invitation can no
  longer be accepted because the shared class ended.

## Direct messages

| Method | Path | Body / query | Result |
| --- | --- | --- | --- |
| GET | `/api/messages/:peerId` | `limit` 1–100 (default 30), optional `cursor` from a previous `nextCursor` | `{items:[{id, fromMe, body, createdAt, readAt}], nextCursor, peer}` |
| POST | `/api/messages/:peerId` | `{body}` 1–2000 characters | `{item:{id, fromMe:true, body, createdAt, readAt:null}, peer}` |
| POST | `/api/messages/:peerId/read` | `{}` | `{item:{updated:<count>}}` |

- Messages are only between accepted student peers. Before acceptance the error
  explains that both people must accept. A block ends the connection, so reads
  and writes both return `403`.
- The thread response is chronological (oldest first). The newest page is
  returned by default; `nextCursor` walks toward older messages. Pages do not
  repeat or skip messages. `nextCursor` is `null` when there is no older page.
- Cursor values are opaque base64url strings. A malformed or stale cursor is a
  `400` with a refresh instruction, not a crash.
- `readAt` is set only by the recipient via the read route; unread counts in
  `/api/peers` are computed from messages addressed to the viewer.
- There is **no** `GET /api/messages` inbox and no staff route that lists
  messages. A person can read only their own accepted conversations.
- Message bodies are trimmed and length-bounded. Core rejects oversized request
  bodies before domain code runs.

## Blocks

| Method | Path | Body | Result |
| --- | --- | --- | --- |
| GET | `/api/blocks` | — | `{items:[{id, peer, createdAt}]}` blocks created by the viewer |
| POST | `/api/blocks` | `{peerId}` | `{item:{id, peer, createdAt}}` |
| DELETE | `/api/blocks/:peerId` | — | `{item:{id, unblocked:true}}` |

- A block is immediate and symmetric for access: `arePeers` is false in both
  directions, messages fail both ways, pending invitations are removed, and
  study challenges cannot be created or played. Report access to a blocked
  set owner's shared material is denied.
- Blocks also hide the other person from the viewer's class leaderboard in
  both directions. The filter is viewer-specific: a third classmate's board is
  unaffected, and no block record is exposed.
- Blocking removes the accepted connection. Unblocking **does not** restore
  messaging; a new invitation and acceptance are required.
- Blocks are not disclosed to the blocked person. Their peer list, invitation
  attempts and message sends receive neutral/denied responses.
- A block can target a classmate with an existing connection, message history,
  or a current approved shared class. An arbitrary account id with no
  relationship gets a neutral `404`; there is still no user search. The block
  record is `{id, fromId, toId, createdAt}`.

## Reports

| Method | Path | Who | Result |
| --- | --- | --- | --- |
| POST | `/api/reports` | Any signed-in user with access to the source | `{item:{id, kind, status, createdAt}}` |
| GET | `/api/reports` | Verified teacher/admin | `{items:[report metadata]}` — **no evidence** |
| GET | `/api/reports/:id` | Verified teacher/admin with scope | `{item:{...metadata, evidence}}` |
| PATCH | `/api/reports/:id` | Verified teacher/admin with scope | `{item:{id, status, resolvedAt}}` |

Request:

```json
{ "kind": "message|set|classPost", "sourceId": "...", "reason": "harassment|bullying|spam|unsafe|other", "details": "optional, max 1000" }
```

Authorization happens before a report is written:

- `message`: the reporter must be the sender or recipient. Evidence is only that
  one message (`messageId`, body, sentAt, and the non-reporter party's display
  name), never the rest of the thread. A shared class, when one exists, becomes
  the report's `classId`.
- `set`: the reporter must own the set, hold a live `setShares` `view`/`edit`
  grant, or be an approved member of the class when the set is published to it.
  A share is revalidated against the live relationship (accepted student peer
  connection, current class teacher, approved family link or verified adult
  peer). A deleted/revoked share, class move, removed connection, blocked owner
  or other lost relationship denies access; the report route never becomes a
  side channel around a revoked set relationship.
  Evidence includes the reporter note, title, subject, owner display name,
  version, card count and at most three prompt/answer previews.
- `classPost`: the record must be in `classPosts`, `posts`, `discussions` or
  `classDiscussions`, and the reporter must be an approved member of its class
  (or the owning teacher). Evidence includes title, body preview, author display
  name and class.

Evidence is snapshotted at report time. The list endpoint deliberately omits it;
only the detail endpoint returns it, to the scoped reviewer.

Reporter identity is **not** part of any staff-facing report metadata or
evidence. There is no `reporter`/`reporterId` field, and if the reporter is one
of the message parties (or the owner/author of the reported record), their
embedded reference is removed. This is applied consistently to teachers and
admins; reviewing the reported content does not require knowing who reported it.

Reviewer scope:

- Verified admin sees all reports.
- Verified teacher sees only reports whose `classId` belongs to a class they
  own (`classAccess(..., true)`). A teacher cannot browse another class's
  reports or private messages.
- Neither role receives reporter identity in metadata or evidence.
- Students/parents receive `403`; unrelated teachers receive `404` for a detail
  they cannot see.
- One open report per reporter/source; duplicates return `409`.
- `PATCH` accepts `open|reviewed|dismissed` and records resolver/time internally.

No blanket message inbox, automatic content scanning, email access or
recording is part of this module.

## Class practice leaderboard

| Method | Path | Body / query | Result |
| --- | --- | --- | --- |
| GET | `/api/leaderboard/classes` | — | Classes the viewer can use: `{id,title,subject,period}` |
| GET | `/api/leaderboard` | `classId`, optional `days` 1–30 (default 7) | See below |

Response:

```json
{
  "items": [{"rank":1,"userId":"...","displayName":"Ana Lee","points":30,"practiceCount":3,"isMe":true}],
  "class": {"id":"...","title":"Biology"},
  "period": {"days":7,"from":"...","to":"..."},
  "me": {"rank":1,"points":30,"practiceCount":3,"optedIn":true},
  "notice": "Practice points are a fixed activity credit ..."
}
```

- Only students who set `leaderboardOptIn` through `PATCH /api/me` appear. The
  viewer sees an empty state and their own `me` standing when nobody opted in.
- Only students with a current approved membership in that class are counted,
  including the per-student `isClassMember` check. Campus alone does not count.
- Points are computed **only** from server-written `practiceEvents`
  `{userId, setId, classId|null, correct, total, createdAt}`. There is no POST
  route for points and no client-supplied XP.
- Scoring is bounded participation, not accuracy: each distinct
  (student, set, UTC calendar day) earns a fixed **10 activity points**. At most
  **10 set-days** count in the rolling `days` window, so the maximum is 100.
  `practiceCount` is that capped set-day count. Repeating the same set on the
  same day, replaying a completion, or scoring 0/10 instead of 10/10 does not
  change the credit. A null event `classId` falls back to the set's `classId`.
- Events from other classes, removed/non-approved students, opted-out students,
  future events and events older than the window are ignored. Events with no
  usable `setId` or a non-positive `total` are ignored.
- Blocks are filtered per viewer: if the viewer and a classmate have blocked
  each other (either direction), that classmate does not appear on the viewer's
  board. A third classmate's board is unaffected.
- No grade, GPA, school-grade level, intelligence, accuracy or teacher ranking
  fields are returned or acceptable. Ties share a rank; ordering within a tie
  is by display name (then user id), never by repetition count. Rows are capped
  at 100 and the viewer's own standing is always in `me`.
- `GET /api/leaderboard/classes` returns approved classes for verified students
  and an empty list for a verified student who has no approved class yet.
  Teachers, parents, admins and unverified users receive `403`; staff progress
  views belong to the classroom module, not this student leaderboard.

## Error summary

| Status | Meaning |
| --- | --- |
| 400 | Missing/invalid body, reason, kind, limit, days, cursor or classId |
| 401 | No session |
| 403 | Not an approved student, adult/student message attempt, blocked/ended conversation, or staff scope denied |
| 404 | Neutral invitation target miss, inaccessible report source, unknown connection/report, no class |
| 405 | Wrong method (including any attempt to POST leaderboard points) |
| 409 | Duplicate/open invitation/report |
