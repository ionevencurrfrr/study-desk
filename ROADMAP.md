# River Dell community: first release and later school add-ons

## Current priority: finish all approved work, core-first

The user clarified that every reviewed screen and requested add-on remains approved. Foundation-first sets implementation order; it does not cancel scope or require repeat design approval. `APPROVED-SCOPE-STATUS.md` records the actual preview-versus-implementation audit, and `BUILD-PRIORITIES.md` sets completion order. Connect approved screens to the working app and finish the requested functionality. Screenshots should demonstrate that completion; deployment and school-system authorization remain separate.

## Decision and implementation status

This is the canonical scope and prioritization record for the next version. PRODUCT.md defines the experience; TEACHER-CLASSROOM-PLAN.md supplies supporting workflow details where consistent with this document. This roadmap supersedes earlier proposals for unrelated-school expansion, AI-first positioning and treating every idea as a launch requirement.

TARGET: one River Dell learning community, with distinct high-school and middle-school spaces. Students learn together; teachers communicate and publish work; linked parents follow assignments; authorized school staff support classrooms. AI is optional assistance, not the product's identity.

ACTUAL STATUS: core community workflows are implemented in the Node/SQLite backend and React screens, with HTTP/database, frontend and browser-flow tests. README.md is the implementation and limitations record. The original private Study Desk remains at /local. Official attendance, recording, inbox scanning, live rooms, tutoring and payments remain deferred; no production deployment or school approval is implied.

Release decisions below are product recommendations, not evidence of school approval, paying customers or willingness to pay. No payment processing, new purchases, deployment, DNS change or deploy-key setup is authorized by this document.

## A. Preserve the original study app

Keep these existing tools available without making students pay to recover capabilities they already have:

- Short optional onboarding and editable learning preferences.
- Encrypted local browser profiles, guest sessions, lock/delete and encrypted backup export/import.
- PDF, scanned image, DOCX, PPTX and pasted-text import, with review of extracted text.
- Vocabulary lists and short factual notes as usable study material.
- Flashcards, quizzes, practice tests, source-based notes, book mode, memory practice and cram mode.
- Private test recaps with editable questions and checked-key practice; not official answer keys.
- Daily check-ins, study countdowns, source-grounded answer feedback, supportive end-of-session summaries and personal progress.
- Mobile/computer browser support, accessible controls, dark/light themes and no advertising.

Keep existing limitations explicit: source-based tools are not generative tutoring; local accounts are not cross-device cloud accounts; scores are practice feedback, not school grades. Migration must not silently upload private work or lose old browser-origin data.

## B. Original community release: connected essentials

These are the intended first community release, built in dependency order rather than all shipped at once. Each remains planned until its real UI, API, database, permissions and tests exist.

### B1. Identity, classrooms and schedules

- Online accounts with scoped student, teacher, parent and school-admin permissions.
- Appropriate school/age/consent onboarding; selecting Teacher or Parent is not verification.
- Approved River Dell membership, separate campus/class access and visibly unofficial branding until authorized.
- Per-section classroom codes: teacher + course + period/block + term. Code rotation, expiry, approval and removal.
- Personal study spaces outside classrooms; explicit viewer/editor sharing, no automatic teacher access.
- Schedule populated from approved sections, with configured bell times, rotating days and calendar exceptions.
- Private Now / Next card on computer and phone. A timetable is not physical location or attendance.
- Account recovery design, backups, deletion/export, auditability and local-profile migration before launch with real students.

### B2. Teacher-to-student learning loop

- Teacher upload or paste of existing lesson materials, permitted completed quizzes and notes.
- Editable study guides, flashcards and practice questions; source-based generation works independently of optional AI.
- Draft → teacher review → publish to selected classes, with versions and controlled answer release.
- Assignments, due dates, class announcements and contextual class questions/replies.
- Student submissions and teacher feedback. Do not label a self-reported task completion as a received submission.
- Teacher-selected focus topics such as Important to review. This replaces the need to record every lesson just to find test topics. Never infer or promise exact exam coverage without a teacher's explicit statement.
- Basic class progress: assignment states and practice topics needing review, with definitions and limitations. Teachers must not need a paid analytics package simply to see responses to their own assignments.

### B3. Student-to-student community

- Explicit sharing of notes/study sets and bounded collaboration with approved peers.
- Peer quiz mode: take turns asking questions from a shared set, with a source and a checked answer key where available.
- Head-to-head practice: invite/accept, common versioned questions, server-recorded attempts and results, withdrawal/expiry and replay protection. A first version may be asynchronous; do not call it live multiplayer unless synchronized behavior is actually implemented and tested.
- Mutually accepted peer messaging between approved students. No public student directory or unrestricted adult-to-student social inbox.
- Class discussions, moderation, report/block/mute, rate limits and retention rules. Safety controls are prerequisites, not paid upgrades.
- Optional activity points, badges, class challenges and nickname leaderboards. No punitive streaks, public grade rankings or pressure to spend longer online. XP is not evidence of learning or intelligence.
- Student-reported This was on my test markers on deliberately shared, appropriately released material. Label reports separately from teacher confirmation; do not publish active answer keys, private materials or student schedules to the internet.

### B4. Homework and families

- Personal homework plus teacher-issued assignments, with clear source labels and Today / Due tomorrow / Upcoming / Overdue views.
- Distinguish not started, working, student-marked done, self-reported submitted, submission received and teacher reviewed.
- Task breakdown/checklists and links to relevant materials without AI. Optional generative walkthroughs are not a launch blocker.
- In-app due-tomorrow reminders and preferences. Out-of-app email/push delivery requires a real approved transport, opt-in, timezone-safe jobs, deduplication and delivery tests; do not claim browser timers send reminders after the app closes.
- Authorized guardian linking, permitted homework/deadline/completion views and quizzing a child using shared sets.
- Parent access does not automatically include private peer messages or all personal notes. Safeguarding and lawful school-record policies require separate review.

### B5. School administration baseline

- Verified staff/role administration, membership review, moderation handling and basic school activity overview.
- Aggregate class/assignment progress only for authorized purposes; do not expose another class merely because a user holds a staff label.
- Show operational indicators such as published work and submissions awaiting feedback, with context. Do not automatically rank teachers by student grades, XP, clicks or app time.
- Minimum security logs, restore capability, permissions, privacy controls and abuse handling stay in the baseline. Never paywall safety or make upgrade expiry remove access to a student's own exports.

## C. Later paid-school package: operational depth

Recommended buyer hypothesis: the school/district pays for added administration, integrations and service rather than charging children to communicate or parents to see basic homework. This is an unvalidated packaging choice, not an established business model. No price is set.

Consider adding these only after a school uses the core, requests the workflow and authorizes the data handling:

1. Official attendance workflow: teacher-authorized present/absent/tardy/excused entries, corrections, audit trail, permitted parent view and validated exports/integration. Payment alone is not authorization to collect or publish attendance.
2. Deeper school progress reporting: trends across terms, appropriate cohort comparisons, configurable reports and staff follow-up workflows. Contextual support, not automated teacher-quality judgments or public rankings.
3. Authorized SIS/LMS/roster/calendar integration, SSO and bulk provisioning. Do not claim existing Genesis, Google Classroom, Saturn or other integrations.
4. Advanced assignment/report administration, term rollover, archiving, configurable retention, workflow routing and appropriately restricted bulk exports.
5. School-controlled notification preferences, approved delivery integrations and organization-level delivery administration, beyond basic student reminders.
6. Managed onboarding, timetable setup, data migration assistance, training, dedicated support and operational service commitments that can actually be fulfilled.
7. Optional metered AI assistance or teacher productivity tooling only after quality, privacy, consent and cost controls are validated. No requirement that students use AI for core participation.

Existing branding for River Dell belongs to the core; do not charge again for the identity already promised. Do not promise expansion to unrelated schools under this scope. Paid features must be permission-gated and entitlement-gated separately, with safe downgrade behavior that preserves access and exports under the applicable retention rules.

No subscriptions, payment processor or revenue projections in the initial launch. Validate a buyer and the useful add-on first.

## D. Ideas held back, not quietly integrated

### D1. Live study-session discovery

Keep the explicit user-requested deferral. See ideas/class-study-sessions.md. An opt-in card could eventually show classmates intentionally studying together, not their passive online presence. Reconsider after peer tools work and the user explicitly authorizes the feature. Not automatically a paid feature: its value and placement remain undecided.

### D2. AI classroom note taker / audio recording

DEFER. Do not add a student-facing record button to the first release. First test whether teacher-shared materials and focus-topic labels cover the actual need without recording anyone.

If a school later requests it, design a separate school-approved workflow, preferably teacher-controlled lesson recording or upload, with documented recording permission, appropriate participant consent and accommodation, a clear recording indicator, start/stop controls, restricted audience, transcript review, correction and defined deletion/retention. Browser microphone permission alone does not establish permission to record a classroom. No covert capture, always-on microphones, emotion/voice profiling or AI guarantees about what will appear on an exam.

Audio/transcription and outside AI processing need their own technical, privacy and provider review; do not describe payment as sufficient to enable them. Applicable law and school rules need qualified review before implementation. Preserve authorized accessibility accommodations; deferring this product feature is not a blanket prohibition on a student's approved accommodation.

### D3. AI email triage

DEFER. Teacher announcements and homework should reach students inside the platform first. Start with intentional sharing of a relevant message if needed, not unrestricted mailbox scanning.

A future inbox integration requires provider OAuth, least privilege, school-admin approval where applicable, explicit consent, revocation, retention/deletion and tested handling of untrusted message content. Suggestions should include the source message and require confirmation before creating/changing homework. No sending, deleting, marking read or following email instructions automatically. Mailbox access is not implemented.

### D4. General AI buddy and subject assistants

SECONDARY, not a launch promise. If later added, use one clearly labeled helper with subject context and appropriate tools rather than pretending several branded specialist AIs exist. The core product must work when AI is off. A small help character can navigate study tools without pretending to generate answers. Personal subscription credentials must not be exposed or assumed to cover every student's use.

## E. Who is here versus who is absent

These are different features and must not share a misleading status field:

- Class roster: who is an approved member. Limited class visibility is a core function; no public directory or complete public timetables.
- Scheduled now: what a student's timetable says. Private core feature; not location or attendance.
- Available to study: explicitly opted-in availability for permitted peers, if approved later. Live session discovery remains deferred.
- App connection: an ephemeral technical state, not evidence of physical presence, attention or participation. Do not announce it publicly by default.
- Official attendance: a teacher/authorized-school record in a later school-approved operations module. Never infer absence from not opening the app, microphone use, IP address, phone location or participation points.

Do not show classmates a named list of absent students or absence reasons. A linked parent may see their own child's authorized record; school staff need a legitimate scoped purpose. Corrected attendance must retain an audit trail. Human connection should come from opportunities to interact, not surveillance.

## F. Build gates and handoff

1. Protect and regression-test the existing local tools; establish the cloud/local migration contract.
2. Implement real backend identity, membership, permissions and persistence, then exercise cross-account negative tests.
3. Implement one complete teacher assignment → student response → teacher feedback → permitted parent view flow.
4. Add shared study sets and peer quizzes/challenges; add messaging only with moderation and mutual-connection enforcement.
5. Add timetable, basic progress and gamification surfaces over the same records. Validate browser behavior on desktop and mobile.
6. Complete school/guardian review, security/backup drills and actual notification-provider tests before accepting real community data.
7. Deploy only with separate authorization. A domain and hosting purchase do not make unimplemented roles or shared data features appear.
8. Add paid operations only after actual core use and an agreed school need. No invented customer traction or promised delivery date.

## G. Repository status and source pointers

- PRODUCT.md: connection-first experience and current-versus-target distinction.
- TEACHER-CLASSROOM-PLAN.md: detailed class, role, sharing, homework and security behavior; broader multi-school assumptions are superseded.
- ideas/class-study-sessions.md: explicitly deferred room/discovery idea.
- README.md: how to run the CURRENT local-first application, not a deployment guide for a finished community backend.

Privacy/provider references for later implementation review (not a legal opinion or approval):
- U.S. Department of Education, FAQs on Photos and Videos under FERPA: https://studentprivacy.ed.gov/faq/faqs-photos-and-videos-under-ferpa
- U.S. Department of Education, Protecting Student Privacy While Using Online Educational Services: https://studentprivacy.ed.gov/sites/default/files/resource_document/file/Student%20Privacy%20and%20Online%20Educational%20Services%20%28February%202014%29_0.pdf
- Google, Gmail API scopes: https://developers.google.com/workspace/gmail/api/auth/scopes
- Google, Restricted scope verification: https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification

Google documents Gmail read-only access as restricted; handling restricted-scope data on servers can require verification and a security assessment, subject to applicable exceptions. This is a reason to validate the integration before making it a launch promise. The education privacy references provide context for recordings/online services, not a determination that every classroom recording has the same legal status.
