# Weekly plan import — active implementation contract

User clarified OneNote-page import and deadline extraction must be built now. “This week” is a class-view label for a calendar week, NOT an implementation estimate or one-week usage limit. Design approvals are not blocking this work.

## Scope and boundaries

Implement actual teacher import -> source-based extraction -> editable review -> explicit publish -> authorized student Weekly plan view. Support selected OneNote pages exported as PDF, screenshots, text/paste using existing local extractors. Native .one files and private OneNote links are not readable integrations; reject/explain rather than fake sync. No Microsoft account, paid AI, external upload, whole-notebook ingestion, credentials or deployment. This first pipeline is transparent conservative text/OCR extraction, not generative AI or universal layout recognition.

## Shared frontend/parser contract

`src/community/weekly-plan-extract.ts` exports types and synchronous `extractWeeklyPlan(pages, weekStart)`:
- pages: `{label:string,text:string}[]`, from existing extractFiles or pasted page text.
- weekStart: valid Monday YYYY-MM-DD confirmed by teacher; weekdays anchor to this week, not the device's current day.
- result: `{items:WeeklyPlanDraftItem[],warnings:string[]}`.
- item: `{id:string,kind:'assignment'|'assessment'|'extra-help'|'topic',title:string,date:string|null,time:string|null,endTime:string|null,location:string,source:{label:string,excerpt:string},warnings:string[],included:boolean}`.
- All date strings YYYY-MM-DD; times HH:mm when unambiguous. Missing/ambiguous values remain null with a warning, not invented deadlines. Preserve a short exact source excerpt and page label. Stable draft identifiers should support unchanged reimports; do not use untrusted HTML.
- Distinguish assignments actually due, announced tests/quizzes, help sessions and lesson topics. A Tuesday heading is not itself proof an assignment is due Tuesday. Recognize explicit due cues, clear assessment announcements, weekday/date headings and extra-help time ranges conservatively. Do not treat “no homework” or “review for a quiz” as a new due task. Flag column layouts/contradictory dates and leave uncertain associations for manual review.
- Bound input and output (max 50 items, reasonable total text), surface truncation and no-result states. Explain exact supported patterns. Never create arbitrary sample candidates for an uploaded document.

## Backend contract

Module `server/weekly-plans.mjs`, registration in server/app.mjs. Existing auth/CSRF and class authorization apply. Owner verified teachers create/update; approved class students read published items. No public source-file or draft endpoint. Revalidate current class, owner and membership; parents/admins not added to the weekly-plan UI in this version. Existing authorized parents can see assignments created through the existing homework model normally.

- GET /api/weekly-plans -> {items:[{classId,classTitle,weekStart,version,publishedAt,itemCount}]}; only eligible classes, bound result size and disclose truncation.
- GET /api/classes/:classId/weekly-plans/:weekStart -> {item:Plan|null}; weekStart validated. Current teacher gets source excerpts; student projection omits source and any unrelated private import text.
- PUT same route -> {item:Plan,warnings:string[]}; exact body {expectedVersion:number,reviewed:true,items:PublishedItem[]}. expectedVersion 0 for first publish. Item has exactly {id,kind,title,date,time,endTime,location,source}, not frontend warnings/included fields. String bounds: id80,title120,location160,source.label120,source.excerpt1000; max50 items. Source may be {label:'Manual entry',excerpt:''} for explicitly teacher-authored additions. Validate every item before any writes. Assignment/assessment require a date. Extra-help requires date/start/end/location for integration; unresolved items cannot be published as scheduled events. Topics may be undated.
- Plan {classId,classTitle,weekStart,version,publishedAt,items:[published item fields plus optional assignmentId/extraHelpId]}. Student DTO omits source. No fake grade/attendance/AI verification fields.
- Idempotency: repeated identical published content returns existing result, no duplicate tasks/sessions/notices. A changed stale version gets409. Stable item-to-destination mapping survives edits. Do not overwrite submissions/feedback or teacher edits made through destination panels silently; detect conflicts and require resolution.
- On publish, create/reuse actual class assignments in the existing homework model. Preserve source-only assessment announcements as assessment items, not invented turn-in homework. Topics remain plan items. Create future extra-help sessions through the existing domain's validated publish path so RSVP/reminders continue to work.
- Revised content must present changes for review before publication. Do not silently delete existing assignments or extra-help sessions when an item disappears: preserve linked records and return explicit warnings to manage those destinations. Retain historical linkage to prevent accidental duplication on reimport. For unsupported linked edits/cancellations, fail explicitly before writes or provide a clearly labeled destination-edit path; do not claim synchronizing succeeded.
- Publishing must be atomic with its linked writes. If the existing store/domain helpers cannot compose transactions safely, refactor narrowly with tests rather than issue partial internal HTTP writes. Avoid request re-entry or calling unauthenticated server routes as the importer.
- Past extra-help: do not invent an RSVP session or send a stale reminder. Require teacher to omit/correct the scheduled event for initial release, or explicitly represent it as historical information with no linked live session; document which behavior is implemented.

## Frontend scope

Add Weekly plan for teacher/student navigation and context class selection; preserve all current working pages/theme. Teachers choose own class and week, import selected file(s) or paste, see extraction progress/source and warnings, correct fields/category, include/exclude items, optionally add manually, then review a summary and confirm publication. Any change invalidates confirmation. Preserve input on extraction failure and prevent older results overwriting newer choices. Switching account/class/week clears sensitive transient state and aborts pending extraction. Original file/image/OCR text stays local; only chosen reviewed item fields/source excerpts go to the class owner's server record on explicit publish, with clear copy.

Student view shows published topics, deadlines, announced assessments and extra help for an approved class/week; uses real assignment/extra-help links where supported and no disconnected fake success. Mark update version/time. A past week can be viewed as history; it is not a one-week subscription or deletion rule.

## Backend implementation status (supported limits)

Status: the backend routes below are implemented and covered by real HTTP +
SQLite tests in `server/weekly-plans.test.mjs`. This is not live OneNote sync:
no raw file, PDF, screenshot, notebook or draft endpoint exists on the server,
and only reviewed item fields plus source excerpt/label are stored.

- `GET /api/weekly-plans` returns up to 50 summaries for classes where the
  viewer is the current verified owner teacher or an approved student. When
  more exist the response adds `truncated: true` and `limit: 50`.
- `GET`/`PUT /api/classes/:classId/weekly-plans/:weekStart` validate a real
  Monday. GET returns `{item:null}` when that eligible class/week has no plan.
  The current owner teacher sees item sources; the student projection omits
  `source` and all private import text. Admins and parents are denied.
- PUT requires `{expectedVersion, reviewed:true, items}` with at most 50
  items, stable item ids and the documented string bounds. Every item
  is validated, and every linked-destination conflict is resolved, before the
  first write; the plan and its homework/session writes share one store
  transaction, so a mixed-invalid batch creates nothing.
- Identical republished content at the current `expectedVersion` returns the
  existing version without new tasks, sessions or notices. Any other version
  mismatch is `409`.

Linked-record behaviour actually implemented:

- `assignment` items create real class homework with title, due date and due
  time. Revisions support safe updates to those three fields **only while the
  destination still matches the last synced snapshot**; submissions and
  feedback remain untouched. A destination-panel edit is a `409` conflict, not
  a silent overwrite.
- `assessment` and `topic` items remain plan-only; they never create invented
  homework.
- Future `extra-help` items create real sessions through the existing validated
  publish path, so student RSVP and notices work. Linked extra-help field edits
  are **not supported** by plan import and return `409` before writes; the
  teacher must edit the session in Extra help, or remove the item and publish a
  new one with a new item id.
- Removed items are never deleted or cancelled. The item-to-destination link is
  retained as inactive history and the PUT response returns explicit warnings
  telling the teacher to manage the existing Homework assignment or Extra help
  session. Re-adding the exact same stable item id and fields reuses the
  retained link instead of creating a duplicate. Item ids cannot be reused for
  a different kind.
- **Past extra-help limit:** creating a new extra-help session (first
  publication, or a revised item with no reusable link) requires a start in the
  future; a past or already-started value is rejected with `400` before any
  write. A past week remains readable as history, and an already-linked session
  that has since started is retained only as plan history; no replacement
  session, RSVP row or stale reminder is invented. To publish a past week that
  has no such link, omit or correct its extra-help items. This release does not
  create a plan-only placeholder for a past extra-help item.

## Verification

Strict TDD. Parser tests for English weekly pages, explicit dates, weekday-relative dates, missing times, negation, wrong weeks, OCR noise/column ambiguity, duplicate rows and source preservation. Real PDF and synthetic screenshot extraction must be exercised through the UI or integration harness. Backend HTTP tests for authorization/CSRF, reviewed gate, validation/atomicity, idempotency, version conflicts, correct existing-model records, source redaction and persistence. Real teacher upload/paste -> review -> publish -> student read -> assignments/extra-help readback, plus duplicate import/revocation. No real school account or private notebook content used in QA. Report exact limits and do not call this live OneNote sync.
