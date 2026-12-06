# Approved scope and implementation audit (ClassAmigo `v2`)

## Approval correction

All screens already reviewed are approved, including the requested add-ons. Do not ask for the same approvals again. Superseded variants stay superseded (e.g. roster-first classmates → friend-first Friends; queue-only school home → full admin workspace). Public deployment, paid services, school-system access and real student rollout remain separate approvals.

## Rename and white-label

The product is now **ClassAmigo** (classamigo.com). School identity (theme, badge, wordmark split, slogans, independence notice) is configuration (`server/brand-presets.json`, `BRAND`/`BRAND_*` env, `/api/config.branding`). `v2` defaults to the neutral ClassAmigo theme; the `rdhs` branch defaults to River Dell. The approved design snapshots in `design-review/` keep their original StuddyBuddy/River Dell look as historical approval records.

## Approved designs now integrated into the real React app (real APIs, tests)

| Design | Production screen | Backed by |
| --- | --- | --- |
| 01/16 Entrance | `Entrance` inside `AuthGate` (sign-in, registration, recovery unchanged; `?signin` opens login) | existing auth routes |
| 02 Student setup | `StudyNeeds` (3 optional questions, Today card, My account summary) | **new** `/api/me/study-needs` (student-only, private) |
| 03 Today + assigned-quiz addition | `StudentToday` (role landing for students) | `/schedule`, `/homework`, `/sets`, `/challenges`, `/classes/:id/posts`, `/announcements` |
| 04 Study library | `StudyLibrary` (+ unscored flashcards) | `/sets`, `/sets/:id/practice` |
| 05 Practice quiz | `PracticeQuiz` (one question at a time, hint, recap, unsaved review round) | **new** `/practice/:id/check` and `/practice/:id/hint`; existing submit |
| 06 Head-to-head | `HeadToHead` (invite, pending, waiting, result) | `/challenges*`, `/peers` |
| 07 Classmates | superseded by friend-first `PeersPanel` (Friends) — intentionally not the roster-first layout | social routes |
| 08 Messages | `MessagesScreen` | `/peers`, `/messages/:peerId*`, `/blocks`, `/reports` |
| 09 Classroom | `ClassroomScreen` (Feed / Assigned / Study; pending members see nothing) | class, posts, homework, sets routes |
| 10 Teacher home | `TeacherHome` (role landing for teachers) | `/classes`, `/homework`, `/homework/:id/submissions`, posts |
| 11 v2 Material-first + 11 assignment setup | `TeacherCreate` | local `src/import` extraction (PDF/DOCX/PPTX/OCR/text), `/sets`, `/sets/:id/publish`, `/homework/assignments` |
| 12 Teacher feedback | `FeedbackReview` | submissions + `/homework/:id/feedback` |
| 13 Parent home | `ParentHome` (role landing for parents) | `/family/children*`, `/family/links` |
| 14 Family practice | `FamilyPractice` (reveal / rate / recap / retry) | `/family/children/:id/quiz-sets/:setId` |
| 15 v2 School admin | `SchoolAdmin` (role landing for verified admins) | `/admin/overview`, `/admin/users`, **new** `/admin/policies`, `/admin/announcements`, `/admin/history`, `/policies`, `/announcements` |

Policies switched off in the admin workspace are enforced server-side on messaging, challenge creation and set sharing.

## Still NOT integrated / not implemented (do not claim)

- **Letter-day badge (03 letter-day variant):** deliberately not shown; there is no school-confirmed date→rotation calendar. Bell schedule, rotation/lunch matching and school calendar administration are not implemented.
- **Generative AI** quiz/flashcard/study-guide generation from arbitrary uploads: not connected. Drafts come only from explicit `term: definition` lines with source slide/page provenance. `src/ai` / `AIStudyHelper` (on-device helper) is committed but not wired into the community app.
- **Admin portal-preview sandbox** ("see the app from every side") and granular per-staff permissions: not implemented.
- **Friend-visible class lists** (Only me / My friends) with server-enforced sharing: not implemented.
- **Classmate avatars on Today** and per-second countdowns: Today shows remaining minutes from configured times only.
- Live OneNote sync, email-draft coach, tenant-separated multi-school operation, website-derived branding: not implemented.
- Family-practice ratings and the practice review round are kept in page memory only by design.

## External readiness (separate from screen approval)

Official calendar accuracy; authorized school integrations; push provider configuration and real-device delivery; deployment/HTTPS/backups (see `deploy/` on `v2`/`rdhs`); school privacy/security review before real student use.
