# Approved scope and implementation audit

## Approval correction

The user explicitly clarified: **all screens already reviewed are approved, including the requested add-ons.** Do not ask for the same approvals again or use an old “awaiting approval” label to block implementation. The latest school-spirit branding and student Extra Help page are covered. Superseded/rejected historical variants stay superseded; use their approved replacements.

Foundation-first is an implementation ORDER, not permission to drop approved work. Finish and connect approved designs and requested functionality, then verify the combined app. Subsequent screenshots should demonstrate completed integration and invite corrections, not restart approval of settled designs. Public deployment, paid services, school-system access and real student rollout remain separate approvals.

## Evidence inspected

- All discovered design-review brief files: preserved in `docs/design-brief-inventory.json`.
- `src/main.tsx` routes the root app to `CommunityApp` and `/local` to the legacy private desk. It does not route through the standalone design-review HTML pages.
- `CommunityApp.tsx` currently uses a generic role-aware home, with functional panels for classes, study sets, assignments, schedules, friends, family, extra help and moderation.
- `StudySetsPanel.tsx` has real local file extraction and deterministic term/definition card building; this is NOT full AI generation from arbitrary class notes or slides.
- `FamilyPanel.tsx` has authorized linked-child assignment/feedback views and a typed-answer quiz; this is NOT the approved parent oral-practice reveal/rate/recap design.
- `SchoolPanel.tsx` has actual overview/account approvals; this is NOT the approved full administration workspace and all its proposed management controls.

## Working locally, not a public deployment

- School-spirit theme, reusable complete circular badge, wordmark and slogans in actual app sign-in/shell; sticky branding across roles.
- Accounts/session/recovery and role/class/family authorization.
- Class creation, section-code joining/approval, class posts/discussions.
- Private/shared/published study sets, file text extraction, term-definition cards, quizzes/flashcards and asynchronous challenges.
- Assignments, submissions and teacher feedback; authorized family views and basic parent quizzes.
- Exact-username friend lookup, requests/acceptance, chat, block/report and revocation.
- Student schedule screenshot OCR/manual entry, reviewed private persistence, skip/edit/reload. These personal lists are not wired to official rotation timing.
- Now/Next from configured approved-class meeting times (not a connected official River Dell rotation/calendar).
- Extra-help manual publish/edit/cancel, follow, RSVP/withdraw, teacher-only attendee list and in-app notices/reminders.
- Optional device-push code, opt-ins and tested synthetic transport. Live device delivery is not configured or verified.
- Weekly plan: real local PDF extraction, screenshot OCR and paste; editable source-backed dates, explicit teacher review/publication, student source-redacted readback, actual linked assignments/extra-help, duplicate-import protection and history. Native .one files, private notebook links and table-layout inference are unsupported.

## Approved screens still needing production UI integration

1. Four-choice entrance and optional student study-needs setup: standalone designs exist; actual app starts at AuthGate, and the legacy private desk has its separate onboarding.
2. Approved student Today: greeting/day layout, assigned-practice placement and polished school-day view remain separate; official date-to-letter calendar, rotation/lunch matching and per-second timetable countdown are not connected.
3. Study library, practice quiz, head-to-head, classmates/friends/messages and classroom designs: working underlying panels exist, but matching the approved screen compositions and navigation remains integration work. Use the newer friend-first direction rather than restoring superseded roster-first discovery.
4. Teacher home, material-first creation, assignment setup and feedback review: underlying class/material/assignment/feedback features exist, but the approved complete layouts/workflow need integration. Full source-grounded AI quiz/flashcard/study-guide generation from arbitrary uploads remains unimplemented.
5. Parent home and parent-led oral study session: authorized data and a basic quiz exist, but approved home/reveal/rating/recap flow remains standalone.
6. Full school administration workspace: demo portal-screen viewer and draft controls are design previews. Actual SchoolPanel is still narrower. School-level feature policies, calendar administration, school announcements and administrative change-history controls need real implementations where not already covered by classroom APIs.

## Requested functionality not implemented / not yet shown as a finished page

- Friend-visible class-list visibility (Only me / My friends), with actual server-enforced sharing.
- Live private OneNote notebook synchronization. Exported-page PDF/screenshot/paste import, reviewed deadline extraction and real assignment/extra-help publication are now implemented locally; see WEEKLY-PLAN-IMPORT.md for limits.
- Email-draft coach (discussed idea; not an existing screen or implemented feature).
- Automatic website-derived school branding and tenant-separated multi-school setup: requested future expansion, not a blocker for the River Dell release and not implemented.

These are not missing design approvals for screens already shown. They are implementation tasks or, for genuinely new/unseen layouts, future completion reviews. Do not silently mark unbuilt features complete or omit them because they are called add-ons.

## External readiness, separate from screen approval

Official calendar/source accuracy; authorized school/Microsoft/Genesis integrations where needed; provider configuration and real-device delivery; deployment/HTTPS/backups; school and privacy/security review before real student use. These cannot be solved by a screenshot approval and must not be conflated with it.
