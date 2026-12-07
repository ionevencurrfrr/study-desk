# ClassAmigo — independent study community ([classamigo.com](https://classamigo.com))

ClassAmigo (formerly "StuddyBuddy") is one codebase that can be white-labeled per school. **This is the `rdhs` branch:** the same code as `v2`, with the River Dell theme, Hawks badge and slogans as the default brand (`BRAND=river-dell`, planned host `rdhs.classamigo.com`). The neutral ClassAmigo theme is the default on `v2` and is still available here with `BRAND=classamigo`. A working development build: React/TypeScript UI plus a Node HTTP API and persistent SQLite database. Community work is stored on this app's server. The original encrypted, device-only Study Desk remains available at `/local`.

**Independent student project; not affiliated with or endorsed by any school or district, including River Dell schools.** A separate read-only screenshot preview uses fictional data. The full community backend, custom domain and production launch are not deployed. Do not collect real school/student records before the appropriate adult/school privacy and security review.

## Run the actual application locally

Tested with Node **26.12.1**. The server uses built-in `node:sqlite`. Core study/community features need no external API service. Optional Web Push uses browser push services only after an operator configures it.

```sh
npm ci
npm run prepare:assets
npm run build
npm start
```

Open `http://127.0.0.1:4180`. The root is the community; `/local` is the original private study desk. `npm run preview` serves static files only and does **not** supply community accounts or shared data. Do not deploy only `dist/` expecting these server features to work.

Development defaults bind to loopback, permit localhost/127.0.0.1 and allow registration. Data persists at `data/community.sqlite`; restart does not delete it. `.env.example` documents settings, and `npm start` optionally reads a local `.env`. Databases, credentials and runtime files are ignored by Git.

## School branding (white-label configuration)

Branding is presentation only — it never grants access or implies endorsement. The server resolves it at startup and returns it on `GET /api/config` (`branding`); the React app applies its theme, badge, wordmark and slogans. Presets live in `server/brand-presets.json`:

| `BRAND` | Look | Default on |
| --- | --- | --- |
| `classamigo` | Neutral navy/sky/coral theme, ClassAmigo mark, no school named | `v2` |
| `river-dell` | River Dell black/gold/cream school-spirit theme, Hawks badge, “River Dell. Learning together.” | `rdhs` |

Optional overrides (bounded plain text, validated at startup; an invalid value stops the server): `BRAND_SCHOOL_NAME`, `BRAND_SCHOOL_FULL_NAME`, `BRAND_COMMUNITY_LABEL`, `BRAND_EYEBROW`, `BRAND_SLOGAN_LEAD`, `BRAND_SLOGAN_ACCENT`, `BRAND_SUPPORTING`, `BRAND_BADGE_SRC` (must be a local `/brand/<file>.svg|png|webp`), `BRAND_BADGE_ALT`, `BRAND_THEME` (`classamigo` or `river-dell`), `BRAND_DOMAIN`, `BRAND_SHORT_INDEPENDENCE`, `BRAND_INDEPENDENCE_NOTICE`. Renaming the school without an explicit notice regenerates the “not affiliated with … ” disclaimer so another school's name is never left behind. Only add a school's badge with permission to use it. Campus ids (`rdhs`/`rdms`) are internal data keys shown as “High school”/“Middle school”; a true multi-tenant, multi-school setup is still future work.

### Local account and approval flow

1. Create ordinary student/teacher/parent accounts through the browser. Use synthetic data for development. Accounts have one primary role in this version.
2. A trusted adult/school operator can bootstrap the administrative account locally:

```sh
node server/admin.mjs --db data/community.sqlite --username site.admin --display-name "Site Admin" --campus rdhs
```

The CLI reads the password from stdin (hidden on a TTY). It does not accept a password flag or install any hosting/deploy key. Never paste real passwords/recovery codes into messages or source control. Keep the one-time recovery code private.

3. Sign in as that admin and use **School overview** to approve legitimate staff accounts. A signup role or checkbox is not identity or guardian verification.
4. An approved teacher creates a section, shares its code with the intended class and approves student join requests. This unlocks that section; membership remains revocable.
5. Parents request a child link in **Family**. An authorized admin checks the relationship outside the app before approval. An unmatched/pending request reveals no child profile.

Under-13 online signup is blocked. Ages 13–17 require a guardian-permission declaration, explicitly not independently verified consent. Production registrations default closed. This is not a certified school identity, consent, attendance or student-record system.

## Integrated approved screens (v2)

Each role now lands on its approved home: students on **Today**, teachers on **Your teaching day**, parents on **A little help from home**, verified admins on the **school administration workspace**. The four-role entrance, optional private study setup, study library, one-question practice quiz, head-to-head, messages, classroom, material-first creation with assignment setup, feedback review, parent oral practice and admin policies/announcements/change history are wired to the real API. See `APPROVED-SCOPE-STATUS.md` for the exact mapping and for what is still not built (no letter days without a confirmed calendar, no generative AI, no admin portal-preview sandbox).

## Implemented community workflows

- **Real accounts:** scrypt password hashes, host-only HTTP-only sessions, CSRF/origin checks, explicit host allowlist, request limits, 12-character password minimum and recovery-code rotation. Role approval is enforced on the server.
- **Classrooms:** separate HS/MS scope, per-section period/term codes, preview/request/approval/removal, code rotation/closure, archiving, role-safe rosters, teacher announcements and class discussions.
- **Schedule:** private Now / Next from explicitly configured class times, school timezone and date exceptions. No invented official bell schedule, GPS or attendance inference.
- **Study sets:** personal sets for students/teachers/parents; intentional local file extraction then server save; editable cards from supplied term/definition notes; reviewed teacher publication; view/edit sharing through permitted current peer/class/family relationships. Published edits return to draft.
- **Practice:** flashcards, server-scored quizzes, explicit alternative answers, practice history records and asynchronous head-to-head challenges with immutable questions, cancellation/expiry and duplicate-score protection. These are practice checks, not official grades or secure high-stakes exams.
- **Past-test markers:** students can mark specific cards on released past material, with shared counts, no reporter names, moderation controls and version invalidation. These are student reports—not predictions of future tests.
- **Assignments:** personal practice tasks, teacher study guides and other class assignments, Today/Tomorrow/Upcoming/Overdue, separate self-reported done/received submission/teacher feedback, text submissions, deterministic checklists and in-app due-tomorrow reminders.
- **Families:** admin-approved links, immediate revocation, permitted class homework/feedback and parent-led quizzing. No private peer-chat or personal-note access by default.
- **Weekly plan:** teachers select a class/week and import a selected OneNote page exported as PDF, screenshot or pasted text. Local extraction proposes dates/tasks with source excerpts; teachers correct/include items and explicitly publish. Assignments and future extra-help sessions become actual linked records; assessments/topics remain announcements. Students see the published plan without private source excerpts. Reimports are versioned/idempotent, not destructive sync. Ambiguous dates/times need correction; native `.one`, private notebook links and table-column inference are unsupported. See `WEEKLY-PLAN-IMPORT.md` and `docs/weekly-plan-extraction.md`.
- **Friends:** exact-username lookup for verified, approved same-campus students (classes may differ), mutual acceptance, student-only messages, blocking, reporting, unfriending, bounded thread history and opt-in class practice leaderboards. No directory, presence or location data. Points reward bounded participation, not accuracy or grades.
- **Staff:** school account approvals and operational overview; class-level practice/submission/feedback counts; scoped report evidence/review. No automatic teacher-quality rankings or blanket private-chat inbox.
- **UI:** actual role-specific navigation, mobile layout, dark/light colors, loading/empty/error states and explicit unofficial-project labeling.

See `server/*-api.md` for domain contracts. The UI uses those real routes; there is no fabricated activity or demo population in normal startup.

## Short school introduction

`docs/principal-notes.html` is the short community-focused meeting handout. Run `node scripts/principal-pdf.mjs` with Playwright Chromium installed to produce the one-page PDF. The longer `docs/principal-brief.html` remains background for an IT/privacy discussion.

## Original private tools preserved

At `/local`: encrypted browser profiles and backups, temporary guest sessions, short onboarding, document/OCR import, vocabulary/short notes, flashcards, five quiz formats, practice tests, notes/book/cram/memory modes, daily check-ins, session countdowns, private test recaps, answer feedback and encouragement.

These remain device-local, not automatically synchronized to a community account. On a new hostname, restore an encrypted backup from the previous site through the private desk. The old password is not converted into a cloud login, and no existing notes are silently uploaded. Keep the old site available during migration.

## Verification

```sh
npm run check
npx playwright install chromium --only-shell
npm run test:community
```

`check` runs all frontend/engine tests, real HTTP/SQLite server tests and the TypeScript/Vite production build. `test:community` starts a disposable isolated server/database with explicitly synthetic accounts, then exercises the real browser teacher → student → parent and peer flows. It checks pending access, publication, submissions/feedback, parent authorization, messages, challenges, blocks, mobile layout and the legacy desk. Screenshots/results go to `.cache/community-evidence/` and are not tracked.

Provider delivery, school integrations and a live production deployment are not established by these tests. Physical iPhone/Chromebook testing and independent security/privacy review remain outstanding.

## Deliberately not enabled / unfinished beyond this build

- No generative AI in the community app (the on-device `src/ai` helper is not wired in), classroom audio recording, mailbox scanning, official attendance, live study-room discovery, tutoring marketplace or billing. These remain later/deferred scope; see `ROADMAP.md` and `ideas/`.
- **Optional Web Push is implemented but not enabled or phone-verified.** My account includes notification choices and permission-aware assignment updates. The server supports one daily combined study/due-tomorrow/needs-checking digest, with generic lock-screen text and revalidation of current permissions. All preferences start off. Operator VAPID configuration, HTTPS, installation/permission on iPhone and a running worker are required. No deployment keys were generated. No real phone received a notification during verification. Email/SMS are not implemented. See `server/push-api.md`.
- Head-to-head practice is asynchronous, not a synchronized live match or video call.
- No school SIS/LMS/Genesis/Google Classroom integration, official timetable sync or third-party SSO.
- One primary role per account; multi-role switching, advanced reporting, broader gamification/badge programs and full organizational lifecycle automation are not implemented.
- Automatic local-vault-to-cloud migration, cloud account self-service export/deletion, robust operator retention workflows and automatic backup/restore jobs are not implemented. Personal tasks/sets/shares can be removed through their controls; server-wide data requests need an authorized operator and an agreed policy before real use.
- Password-based staff authentication currently has no MFA. No public-school-scale load test or independent audit has been completed.

These are real launch gates, not details a domain purchase or API key automatically solves.

## Packaging, not deployment

**Production packaging lives in `deploy/`** (on `v2` and `rdhs`): `deploy/Dockerfile` (multi-stage Node 26, production deps only, built-in `node:sqlite`, runs `npm start`), two independent compose stacks — `deploy/classamigo/` (classamigo.com, www → apex) and `deploy/classamigo-rdhs/` (rdhs.classamigo.com) — each with its own container, bridge network, data volume, loopback port (4281/4282), healthcheck and Traefik labels, plus `.env.example` files, `deploy/backup.sh` and `deploy/RUNBOOK.md` (exact host steps, backup/restore, rollback). The older root `Dockerfile`/`compose.yaml` remain for reference only.

None of this was built or run here: no Docker daemon was available, so the compose files and Dockerfile were reviewed statically only. The Node server itself was started in production mode locally and answered `/api/health` (and rejected an unknown Host with 403).

Production requires an explicit `ALLOWED_HOSTS` and HTTPS; secure cookies are enabled and registrations default closed. Keep the database on persistent private storage outside `dist/`. Back up with a consistent SQLite procedure (`deploy/backup.sh` uses `VACUUM INTO`), never by copying a live database while ignoring its WAL. Establish a retention/deletion policy and adult/school oversight before a real pilot.

Updating source is not a deployment. The existing public static site and `gh-pages` branch must not be replaced without separate approval. No purchase, provider signup or production change is performed by these files.
