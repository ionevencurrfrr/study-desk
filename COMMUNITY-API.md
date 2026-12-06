# Community architecture

The implementation and its verified limitations are listed in README.md. Domain-level request/response contracts live in `server/core-api.md`, `classrooms-api.md`, `study-api.md`, `social-api.md` and `homework-api.md`.

## Runtime

Node 26 ESM with built-in HTTP, cryptography and SQLite. `server/app.mjs` composes all domain registrations. `server/index.mjs` applies environment configuration and starts the listener. No external API account is required for core functionality.

`createApp({dbPath,register,secureCookies,allowedHosts,registrationOpen,staticDir})` returns `{server,store,close}`. Router handlers receive authenticated context and return JSON. Public endpoints must be explicitly registered. Authenticated writes require CSRF and browser-origin checks. The store offers `get`, `list`, `put`, `delete`, synchronous `tx`, and `close`; persistent production storage must be outside the static build directory.

## Authorization

Accounts have one primary student/teacher/parent/admin role and approved status. Roles are not proof of school identity; staff verification and family relationship review are administrative processes. Class membership is separately approved and checked on every request. Campus selection does not grant membership.

`access.mjs` centralizes class/member/parent checks. `social.mjs` checks mutual same-campus approved-student friendships and blocks; friends may be in different classes, while classroom content still requires class membership. `study.mjs` revalidates current peer/class/family relationships for sharing; copies of already-downloaded material cannot be recalled. Guardian visibility never implies access to a child's private notes or messages.

## Domains

- `classrooms.mjs`: sections, join codes, enrollment, discussions, announcements, date-aware private schedules.
- `study.mjs`: private/shared/published sets, reviewed versions, practice, asynchronous challenges, reported-content review.
- `test-markers.mjs`: version-specific student reports about released past test material; viewer-limited counts, withdrawal and staff hiding. No verified exam prediction.
- `social.mjs`: invitations, accepted student messaging, blocks, scoped evidence reports and optional class participation leaderboards.
- `homework.mjs`: personal tasks, class assignments, received submissions, separate feedback, guardian links, parent quizzes and in-app reminders.
- `school.mjs`: authorized operational overview and private class practice/submission counts—not attendance or teacher ratings.

## Browser

`src/main.tsx` serves the shared community at `/` and the preserved private Study Desk at `/local`. `CommunityApp` manages the authenticated session and role-specific views; `api.ts` sends same-origin cookies and an in-memory CSRF token. UI navigation never replaces server authorization.

Community work is server-stored; old encrypted browser profiles are separate and are not automatically uploaded. Study documents are extracted in the browser, then saved to the community only through an explicit action. Generative AI, audio recording, inbox scanning, attendance, live-room discovery, tutoring and payment handling are not enabled.

## Verification

Use `npm run check` for frontend/engine tests, real HTTP/SQLite tests and a production build. `npm run test:community` exercises the combined browser workflows using disposable synthetic data. Docker packaging is provided but has not been runtime-verified in this development environment. Production deployment, provider setup and school approval are separate steps.
