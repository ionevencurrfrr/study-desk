# StuddyBuddy — River Dell learning community

## Scope decisions and release tiers

ROADMAP.md is the canonical first-release / later paid-school / deferred-feature decision record. Preserve existing free study tools. Prioritize the human community loop; keep official attendance for later school-approved operations, and defer classroom recording, inbox scanning and live study-session discovery. No feature is implemented merely because it appears in these plans.

## Current product direction

Connection-first, not AI-first. Build a River Dell-only learning community with separate high-school and middle-school spaces. The primary value is students learning with classmates, teachers interacting with their classes, parents following authorized children's assignments, and school staff understanding progress and supporting teachers.

Use friendly, colorful, short-session learning and optional peer challenges. Do not copy another product's branding, proprietary characters or assets. No punitive streaks, manipulative engagement prompts or public ranking of struggling students.

School approval has not been established. Keep school-specific previews visibly unofficial; do not imply district sponsorship or access to official school records.

This document defines the target direction. A working Node/SQLite community now implements the core classroom, homework, family, peer and staff workflows; README.md lists the exercised features and remaining launch gates. The private Study Desk is preserved at /local. Deferred ideas are not implemented just because they appear in this brief.

## One connected system, permissioned views

The classroom is the main shared workspace. A common set of accounts, approved memberships, class sections, materials, assignments, submissions, practice events and consented family links supports different views rather than independent portal copies.

- Students: join their own approved classes; see homework and shared materials; exchange permitted notes; quiz classmates; take head-to-head challenges; message mutually connected approved student peers with block/report controls.
- Teachers: create sections per period/term, approve membership, publish reviewed materials, assign work, answer questions in class threads, review submissions and see which topics need further teaching. Teacher-student communication is scoped to educational class workflows, not an unrestricted social inbox.
- Parents: link through an authorized guardian process, see permitted assignments/deadlines/completion and quiz their child from shared study sets. No default access to private student-to-student messages, unrelated children or every private note.
- School staff: role-limited oversight of class activity, assignment completion, submissions awaiting review and topic-level learning needs. Use contextual indicators to support staff, not automatic teacher rankings based on clicks, XP, student practice scores or app time. Absence of app activity does not establish absence of teaching or learning.

Example target workflow: teacher publishes an assignment and study set → students see it in their class and homework list → classmates practice together → progress/submission events update appropriate teacher views → linked parents see the permitted completion state → authorized school staff see suitable aggregate indicators. Self-reported completion, received submission, teacher review and practice results remain distinct throughout.

Every view and file request must enforce permissions on the server. A role dropdown, subdomain, classroom code or guessed record identifier is not authorization. School oversight is not blanket access to private peer chats or personal work.

## Now / Next schedule card

Requested browser feature, not yet implemented: after signing in on a computer or phone, students can see their currently scheduled class, period/block, its end time, and their next class. Selecting the card opens the relevant class workspace with assignments, shared materials and class conversations.

Use approved classroom memberships plus a configured school timetable. Classroom codes supply section membership; they do not by themselves supply correct bell times. Support separate high-school/middle-school schedules, school timezone, rotating days, breaks/lunch, holidays, delayed openings and early dismissals. Identify manually entered/unverified schedules, and show an honest setup or unknown-schedule state instead of guessing. Outside scheduled classes, show the next scheduled event or that classes have ended. Refresh at time boundaries and when a sleeping browser resumes.

This is a timetable calculation, NOT GPS, attendance verification, or evidence that a student is physically in a room. Show it privately to the student by default; do not broadcast location-like status to peers. Do not claim an official calendar integration without an authorized, tested data source. A live study-session presence feature remains separately deferred.

## Product priorities

1. Real online accounts, approved River Dell membership, roles, classroom codes and schedules, with tested access controls and migration from existing browser profiles.
2. Teacher publishing, assignments, student homework and class questions/announcements.
3. Explicit personal sharing, peer quizzes, head-to-head practice and mutually accepted peer messaging, with moderation, reporting and blocking before release.
4. Authorized parent assignment/quiz views and school/staff progress views with clear metric definitions and privacy limits.
5. Friendly daily goals, activity-based badges, cooperative challenges and optional class-only competition. No claims that XP measures intelligence, grades or teacher effectiveness.
6. Optional AI help as a secondary tool. Core studying and community functions must work without it. External AI must remain honestly unavailable until configured and tested.

AI email scanning is not a launch dependency. It requires separate consent, provider authorization, school approval where applicable, privacy review and real integration testing. Never request an email password or claim access merely because an account exists.

Live class study rooms and session-discovery cards are IDEA ONLY, explicitly deferred. See ideas/class-study-sessions.md. This feature must not slip into the current implementation merely because it fits the community direction.

## Development and release boundaries

The user authorized repository development, not deployment. Do not deploy, change DNS, purchase services, configure deploy keys or trigger a live publishing workflow without a later explicit approval. Check repository automation before any push that could deploy. Domain ownership and server readiness are not established by examples in planning documents.

Keep the application independent of private operator systems, chats, memory, connected apps and credentials. No personal operator information, secrets or private machine paths in public source. School and shared features require appropriate privacy/security review before real student data is collected; no claim of compliance or production readiness from passing unit tests alone.

## Existing application: preserve working behavior

Study Desk is currently an independent, free, local-first educational web app. Existing encrypted browser profiles and guest sessions are not cloud accounts.

Primary existing path: create/unlock local profile → short onboarding → add permitted material → review extracted pages → choose a study mode → answer with source-linked feedback → save progress → export an encrypted backup.

Preserve PDF/image/DOCX/PPTX/text import, OCR, flashcards, five quiz formats, practice tests, extractive notes, memorization, book/cram modes, progress, upcoming tests, daily check-ins, countdowns and private test recaps. Keep extractive organization separate from generative AI. Do not claim perfect grading or working AI inference when unverified.

Existing privacy: separate encrypted IndexedDB profiles, password keys in memory, shared-device lock/delete, encrypted backups, local file processing and explicit temporary guest sessions. An online workspace must disclose its different storage/sharing behavior and must not silently upload existing personal work. A change of domain requires a tested migration path.

## Acceptance

Preserve existing unit, build, import, persistence and browser tests. New shared features require real HTTP/database tests, multi-account browser tests, negative authorization tests, moderation flows and real cross-device-style persistence checks. Provider simulations prove only application behavior; identify credentials/approval-dependent features and never label them live-tested. Deployment and production verification remain separately authorized work.
