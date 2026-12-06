# Study sets HTTP API

Implemented by `server/study.mjs` (`registerStudy`) and exercised by
`server/study.test.mjs` through `createApp({ register: [registerStudy] })` with
real HTTP and SQLite. All routes require a signed-in session. Unsafe methods
require the session CSRF header (`x-csrf-token`) and same-origin validation,
which core enforces.

Errors are `{ "error": "message" }` with 400/403/404/409 status. Lists are
`{ "items": [...] }`; single objects are `{ "item": {...} }`. All IDs are
server-assigned. No client-supplied score or XP is accepted anywhere.

## Record types

| Type | Fields (additional fields documented below) |
| --- | --- |
| `sets` | `{id, ownerId, classId\|null, title, subject, sourceText, cards:[{id,prompt,answer}], published, version, versions:[], createdAt, updatedAt, publishedAt\|null}` |
| `setShares` | `{id: set:<id>:<userId>, setId, userId, permission:'view'\|'edit', sharedBy, createdAt, updatedAt}` |
| `practiceAttempts` | `{id, userId, setId, classId\|null, setVersion, mode:'quiz', questions:[{id,cardId,prompt,answer,options\|null}], createdAt, completedAt\|null, answers?, results?, correct?}` |
| `challenges` | `{id, setId, classId\|null, setTitle, setVersion, creatorId, opponentId, status:'pending'\|'active'\|'declined'\|'cancelled'\|'completed'\|'expired', questions:[...], responses:{userId:{answers,results,correct,total,submittedAt}}, createdAt, expiresAt, acceptedAt, completedAt, expiredAt\|null, cancelledAt\|null, cancelReason\|null, winnerId}` |
| `practiceEvents` | `{id, userId, setId, classId\|null, correct, total, source:'practice'\|'challenge', attemptId\|null, challengeId\|null, createdAt}` |
| `setReports` | `{id, setId, cardId\|null, reporterId, reason, note, evidence:{setId,classId,ownerId,setTitle,subject,version,cardId,cardPrompt,cardAnswer,cardCount,cards}, status:'open'\|'resolved'\|'dismissed', createdAt, resolvedAt, resolvedBy}` |

`sets.version` starts at 1. Every content-changing edit (title, subject,
sourceText, cards) archives the previous snapshot in `versions` (last 20) and
increments `version`. Publishing/unpublishing does not create a content
version. A no-op PATCH does not invent a version. `versions` and `publishedAt`
are returned only in an owner's single-set detail, never in list responses.
Any content edit to a published class set sets `published:false` and clears
`publishedAt`; the teacher must explicitly publish again after review.

Practice and challenge questions are built only from stored cards. Multiple-choice
options use the first declared alternative as the displayed choice; typed
answers may use any alternative. Distractors are other stored answers from the
same set; the server never generates subject-matter content. Answers are
normalized (case, surrounding `.`/`!`/`?`, repeated whitespace) before
comparison. Math operators (`+`, `-`, `=`, `/`, `%`, `<`, `>`) are preserved. A
stored answer may declare explicit alternatives separated by `;`: `"x = 4; 4"`
accepts either exact form, while commas, hyphens and signs remain part of the
answer.

### Access rules

- Personal sets are private owner work. A student, teacher or parent may create,
  edit, practice and delete their own personal set before community/class
  approval. Verification is still required before any sharing.
- Sharing is allowed only for verified, currently known relationships:
  - student ↔ student with a current accepted peer connection and no block;
  - teacher ↔ currently approved pupil in a class the teacher owns;
  - parent ↔ approved-linked child (both verified);
  - verified teacher ↔ parent only when the parent has an approved-linked child
    currently enrolled in that teacher's class;
  - verified adult peers (teacher↔teacher or parent↔parent) on the same campus.
  There is no arbitrary adult↔child share. Every read revalidates the live
  relationship, so unsharing, blocking, a removed connection, a revoked family
  link, revoked membership, teacher reassignment or unverification revokes
  access immediately even if the `setShares` row remains.
- Shares are `view` or `edit`. View-only recipients receive cards but no
  `sourceText`, no `versions`, and only a minimal owner `{id,displayName}` DTO.
  Published class material is view-only even when explicitly shared.
- A verified teacher's class set is a draft until `publish` is called with
  `published:true`. Class-set read, edit, delete, publish and share control all
  require the verified teacher who currently owns the class. An unverified
  teacher or a teacher whose class was reassigned loses read and control.
  Published class sets are readable by approved members of that class.
- Parents are not given general set access. With `?childId=<linkedChildId>`
  they can list/read only sets the child can currently read: published class
  sets for a current approved membership, and personal sets currently shared
  with the child through a live relationship. A child's private personal sets
  and their private practice history are never exposed. Parent practice history
  is recomputed against current child access.
- Verified admins can read/list a set only when it is published class material
  or has at least one report, for moderation. They cannot edit or publish.
- Reports can only be filed by an approved student who has shared or class
  access to released material (never the owner, never a draft or private set).
  A report snapshots its evidence at creation. Teacher report DTOs omit
  reporter identity; admins and the reporter receive it.
- Challenges additionally require both students to be mutually accepted peers
  at create/read/answer time and both to have view access to the set. Pending
  and active challenges expire 7 days after creation.

## Routes

### Sets

| Method | Path | Body | Result |
| --- | --- | --- | --- |
| GET | `/api/sets` | – | Accessible sets for the viewer. A parent with `?childId=` gets the family view; without it a parent gets their own personal/shared sets. |
| POST | `/api/sets` | `{title,subject?,sourceText?,cards:[{prompt,answer,id?}],classId?}` | Creates a private personal set for a student, teacher or parent, before approval. A class draft requires a verified teacher with current `classId` access. Students/parents cannot create class sets. |
| GET | `/api/sets/:id` | – | Set with cards for any current access. A parent may add `?childId=` for a linked child's family-visible set; own/shared direct access wins. |
| PATCH | `/api/sets/:id` | any of `{title,subject,sourceText,cards}` | Owner or personal-set edit share. Class sets require the verified owner teacher with current class access. Editing a published class set returns it to draft. Rejects `classId` and `published` changes. |
| DELETE | `/api/sets/:id` | – | Owner only; class sets also require current verified owner-teacher control. Blocked by unresolved (`open`) set reports. Open challenges are cancelled with `cancelReason:'set_deleted'`; shares are removed. |
| POST | `/api/sets/:id/publish` | `{published:boolean}` | Verified teacher who currently owns the set's class. Publish/unpublish a class set. |
| GET | `/api/sets/:id/shares` | – | Owner-only share roster with public user DTOs; class sets require current verified owner-teacher control. |
| POST | `/api/sets/:id/shares` | `{username,permission:'view'\|'edit'}` | Owner-only, verified owner. Target must be a verified account in a current allowed relationship (peer, pupil, linked child, adult peer, or teacher↔linked parent via the class). Class sets must be published, target a class member, and stay view-only. |
| DELETE | `/api/sets/:id/shares/:userId` | – | Owner-only revoke; class sets require current verified owner-teacher control. Access also disappears immediately if the underlying relationship ends. |

Set DTO highlights: `access` is `owner`, `shared`, `class`, `parent` or `admin`;
`canEdit`, `canPublish`, `canModerate`; owner-only `shares`; owner-detail-only
`versions` and `publishedAt`; `permission`; `published`; `version`; `owner`.
View-only recipients receive a minimal `owner:{id,displayName}` and no
`sourceText`. Moderators (current class teacher or verified admin) additionally
receive `openReportCount`. Cards include prompt/answer because this is the study
material itself; quiz start responses do not.

### Practice

| Method | Path | Body | Result |
| --- | --- | --- | --- |
| POST | `/api/sets/:id/practice` | `{mode:'flashcards'}` or `{mode:'quiz',count?}` | Flashcards return stored cards. Quiz creates a server-held attempt and returns `{attemptId,total,questions:[{id,prompt,options\|null}],disclaimer}` with no answers. `count` 1–50, default `min(10,cards)`. |
| POST | `/api/practice/:attemptId/submit` | `{answers:{questionId:string}}` | Attempt owner only, once. Requires every question id. Server scores (accepting explicit `;` alternatives) and returns `{score:{correct,total,percent},results:[{questionId,prompt,yourAnswer,correctAnswer,correct}],disclaimer}`. Second submit returns 409 and records nothing. |
| POST | `/api/practice/:attemptId/check` | `{questionId,answer}` | Attempt owner, open attempt only. Returns `{questionId,yourAnswer,correctAnswer,correct}` for that one question (approved one-at-a-time quiz). The first checked answer is final: a different answer later is `409`, and `submit` always uses checked answers. |
| POST | `/api/practice/:attemptId/hint` | `{questionId}` | Attempt owner, open attempt only. Returns a short deterministic hint (first letter + word count) and records the hint; `submit` reports `hintsUsed`. |
| GET | `/api/practice` | optional `?setId=`, parent `?childId=` | Viewer's own practice events (or a linked child's, for a verified parent), plus `summary:{attempts,correct,total,accuracy}`. Child events are filtered to sets the child can currently read; revoked shares, revoked membership and deleted sets disappear immediately. |

A `practiceEvents` row is written exactly once per validated quiz completion,
using id `practice:<attemptId>`. It contains the server-computed score and
`source:'practice'`; client-supplied points are never stored. Flashcards are
review only and do not create events.

### Challenges (asynchronous, never live)

| Method | Path | Body | Result |
| --- | --- | --- | --- |
| POST | `/api/challenges` | `{setId,peerId\|opponentId\|username\|peerUsername,questionCount?}` | Approved student creators only. Requires mutual peers and both students' set access. Snapshot questions are stored server-side. One open challenge per pair/set. Returns a challenge with no answers. |
| GET | `/api/challenges` | `?box=incoming\|outgoing\|all&status=` | Challenges the viewer participates in and still has peer + set access to. `status` also accepts `expired`. |
| GET | `/api/challenges/:id` | – | Participant only; mutual peers and both set access still required. |
| POST | `/api/challenges/:id/accept` | `{}` | Invited opponent, pending only. |
| POST | `/api/challenges/:id/decline` | `{}` | Invited opponent, pending only. |
| POST | `/api/challenges/:id/cancel` | `{}` | Creator, pending or active only. Does not require the old peer connection or set share; access-revoked creators can still clean up. |
| POST | `/api/challenges/:id/answers` | `{answers:{questionId:string}}` | Participant, active only, once. Server scores; writes `practiceEvents` id `challenge:<id>:<userId>` once. Completed when both participants submit. |

Challenge DTO includes `mode:'async'`, `live:false`, `expiresAt`, cancellation
metadata and a notice that this is not a live match. Pending/active challenges
expire 7 days after `createdAt`; expired challenges cannot be accepted or
answered. Owner deletion of a set cancels open challenges with
`cancelReason:'set_deleted'` rather than leaving a permanent delete lock.
Questions are an immutable snapshot taken at creation; later
set edits do not change them (`set.version` in the DTO is the snapshot version).
Before the viewer submits, question objects contain only `id`, `prompt` and
`options` – never answers. `yourResponse.results` appears only after that viewer
submits. The opponent's score appears only after both submit; the opponent's
typed answers are never returned. `result.scores` is keyed by user id.

### Student issue reports ("test-report markers")

| Method | Path | Body | Result |
| --- | --- | --- | --- |
| POST | `/api/sets/:id/reports` | `{reason:'wrong_answer'\|'unclear'\|'typo'\|'other',cardId?,note?}` | Approved student with shared/class access to released material. Duplicate open reports by the same reporter/card return the existing item with `duplicate:true`. |
| GET | `/api/sets/:id/reports` | optional `?status=open\|resolved\|dismissed` | Verified class teacher for that class, or verified admin. Returns snapshotted evidence with the disclaimer. Teacher DTOs omit `reporter`; admins and the reporter receive it. |
| PATCH | `/api/sets/:id/reports/:reportId` | `{status:'resolved'\|'dismissed'}` | Same moderators. |

Every report response carries: “Student-reported issue. This is not an official
grade or a verified answer key; a teacher or administrator must review it.”
Reports are accepted only for published class material or a set explicitly
shared with the reporting student. A set owner is told to edit instead. Each
report snapshots `setTitle`, `subject`, `version`, `cardId`, `cardPrompt` and
`cardAnswer` at creation, so later edits do not rewrite evidence. A set with an
`open` report cannot be deleted by its owner until a moderator resolves or
dismisses it.

## UI integration

`src/community/StudySetsPanel.tsx` exports `StudySetsPanel({user:Viewer,childId?})`.
It imports `api`/`Viewer` from `./api` and uses `extractFiles` from `../import`
for local file text before any save. It offers:

- paste text, local PDF/image/DOCX/PPTX/text extraction, explicit
  “Build cards from notes” (tab/dash/equals/colon term-definition lines only),
  editable/removable cards, and an explicit “Save study set” action;
- flashcards and server-scored quiz practice with a post-submit report and a
  practice-not-a-grade disclaimer;
- verified relationship-based view/edit sharing for students, teachers and
  parents (peer, pupil, linked child, adult peer, teacher↔linked parent),
  teacher publish/unpublish and report moderation;
- issue reporting with the student-report disclaimer;
- asynchronous challenge create/accept/decline/cancel/answer, labelled “Async ·
  not live”, with scores shown only when the server releases them;
- a read-only family view when a parent passes `childId`.

The panel never inserts example classmates, sets, scores or activity. Empty and
error states are real API states. No client-computed XP is displayed or sent.


## Verification

```sh
node --test server/study.test.mjs
npx vitest run src/community/StudySetsPanel.test.tsx
node --test server/*.test.mjs
npm test
```

`study.test.mjs` starts the real app with `createApp({ register: [registerStudy] })`
and in-memory SQLite, registers accounts over HTTP, writes only fixture records
(classes, memberships, peers) into the same store, and asserts cookies, CSRF,
negative authorization, no-answer-leak responses, single practice-event writes,
immutable challenge snapshots and parent/family boundaries.
