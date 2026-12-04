# StuddyBuddy — supporting classroom specifications

SCOPE UPDATE: ROADMAP.md and PRODUCT.md take precedence. The target is now River Dell only, with high-school and middle-school spaces, not an unrelated-school platform. This document retains detailed workflow/security ideas; its older sequencing and expansion assumptions do not authorize extra launch features. Official attendance is a later school-approved operations feature; recording, inbox AI and live room discovery are deferred. Core shared workflows now exist; see README.md for the exact implementation and limitations.

Status: supporting design requirements. Core role/classroom/family/peer workflows are now implemented and tested locally; hosting/subdomains and production deployment remain unconfigured. README.md separates implementation from remaining target requirements.

## Confirmed direction and assumptions

- Host the platform on the owner's private Hostinger server.
- Use one primary domain and school-branded subdomains; `rdhs.studdybuddy.com` is the user's example, not a claim that the domain is owned or configured.
- Teacher, student and parent are distinct roles with distinct permissions.
- Registration does not grant classroom membership.
- Interpretation to confirm: “cannot join a classroom within a classroom code” means cannot join WITHOUT a classroom code.
- A classroom code belongs to a section: school + teacher/co-teachers + course + period/block + school year/term. Period numbers alone are not unique.
- Students and parents may create personal study assets outside classrooms and explicitly share selected assets for collaboration.
- School authorization and domain ownership are unconfirmed. School-specific previews must remain visibly unofficial until authorization is established.
- The no-unapproved-spending requirement remains active. Hosting on an existing server does not establish unlimited capacity or free external AI/email services.

## 1. Platform and school structure

Proposed routes:
- Primary domain: public information and sign-in entry.
- `app.studdybuddy.com`: personal workspace and linked-family overview.
- `rdhs.studdybuddy.com`: example high-school tenant.
- River Dell middle-school space: separately configured campus access, not a copied application. Unrelated-school onboarding is out of scope.

Each school has its own name, approved branding, colors, support contact, school timezone, calendar/term configuration, feature settings and moderation settings. Use one maintained codebase with tenant configuration rather than forks per school.

Map only approved hostnames to tenant records. Unknown or disabled hostnames must not fall back to another school's data. Reserve infrastructure names such as app, auth, api, admin and www.

Domain ownership, DNS records and TLS setup must be verified before provisioning any hostname. Do not buy a domain, alter shared ingress or imply an official school affiliation without the necessary authorization.

## 2. Identity is separate from permissions

Use one account per person, with role grants scoped to the relevant school and classroom. A person may be a teacher in one school and a parent of a child in another; this must not combine into unrestricted access.

Account creation is open subject to appropriate age/consent requirements. Choosing a role on a signup form is a request, not verification:
- Student: personal tools first; join a class through its enrollment process.
- Parent: personal tools first; no child information until a valid family link exists.
- Teacher: personal tools or a pending teacher workspace; school staff powers require a verified grant.
- School administrator: invited and verified; manages that school's staff, calendar and administrative policies.
- Platform operator: manages infrastructure and tenants, not routine browsing of private student work. Any exceptional support access requires narrow authorization and an audit trail.

Staff/admin accounts need stronger account protection. A school email address alone must not be treated as proof that somebody is a teacher. Never request school-portal passwords.

## 3. Class sections and codes

Teachers create a section with subject/course, period or block, term, applicable days, optional room label and co-teachers. The system generates a random join code.

Recommended enrollment flow:
1. Student signs in and enters the section code.
2. Show a minimal confirmation: school, course, period and teacher display name; do not expose the roster.
3. Apply teacher/school enrollment rules: approval or a pre-authorized roster match where available.
4. Approved membership adds the section to the student's schedule.

Controls: code rotation, disabling, expiry, rate limits, guessing protection, membership removal and audit history. A leaked code is not identity verification. Rotation changes future enrollment, not existing memberships. Never reuse a code for an unrelated term or section.

A classroom code cannot grant teacher or parent permissions. Co-teachers use separate invitations. Parents do not enroll with student codes.

## 4. Schedule behavior

Joining a section fills its configured schedule entry; students should not have to retype the same class details. Support different school years, semesters, rotating-day patterns and grade-level schedules rather than assuming a fixed timetable.

Flag real overlaps without silently replacing a class. A manually entered class or study block is labeled a personal schedule entry, not confirmed classroom membership.

Schedule visibility: the student, authorized linked guardians and staff with a legitimate need under the school's policy. A teacher's membership in one section does not expose a student's entire schedule by default.

Store assignment deadlines consistently and display the school's configured timezone. Daily personal check-ins remain study plans, not attendance or proof of completed work.

## 5. Personal, collaborative and classroom workspaces

Every asset has an owner, workspace, source/version information and an explicit access policy.

Personal workspace:
- Students, parents and teachers can create notes, flashcards, study guides, practice quizzes and recaps.
- Private by default. No teacher/parent obtains automatic access merely because of their role.
- An owner can invite named collaborators as viewer or editor, revoke access and decide whether copying/export is allowed.
- Explain that revocation cannot erase an already downloaded copy.

Classroom workspace:
- Teachers manage class materials, assignments, published study sets and moderated discussions.
- Students access published materials for their own sections and their own submissions/results.
- Editing a personal fork never changes the teacher's original material.
- Personal uploads are not automatically published to a class or school.

Cross-school personal collaboration is a deliberate invitation, not a merger of school records. School policy may restrict collaboration involving school-managed accounts or assets. Avoid a public student directory or unrestricted adult–student direct messaging at launch.

## 6. Teacher content lifecycle

Upload → private draft → source/text review → editable generated study assets → teacher review → selected audience/release time → publish.

Supported source inputs include lesson plans, teaching materials and released/completed quizzes. Preserve the source text and identify generated practice questions separately from exact teacher-provided questions. Do not imply that the unfinished generative AI is already operating.

Separate shareable study sets from assessment answer keys. Unreleased keys must not be included in student API responses or browser bundles merely hidden by CSS. Teachers control when correct answers, explanations and feedback are released.

Version published assets. An assignment references a specific version; updates must not silently change an assessment already in progress. Provide a correction flow when a teacher fixes a question or key.

## 7. Homework and parent permissions

Homework records need an assigner, section or personal owner, instructions, due date/timezone, attachments, visibility and status. Keep these meanings separate:
- Assigned by teacher.
- Personal reminder entered by student or parent.
- Student says complete.
- Submission received by the service.
- Teacher reviewed or graded.

A timer, check-in or self-reported completion is not proof that homework was submitted.

Parents can create personal study assets. With an authorized family link they can view the permitted schedule/homework information, quiz from shared study sets and follow the progress explicitly covered by that link. Parents cannot edit teacher-owned assignments, change official results, view unrelated students or silently enter private discussions.

Family linking must distinguish an approved guardian relationship from an arbitrary invitation. Use a school-authorized guardian flow where available; an independent product needs an appropriate guardian/consent verification design. Do not call a student-sent invite proof of legal guardianship. Support multiple children and multiple authorized guardians, relationship changes and revocation with appropriate safeguarding procedures.

No automatic school-record or homework sync without an authorized integration. First version uses teacher-entered assignments and clearly labeled personal reminders.

### Homework planner, guided help and reminders

Requested addition; not implemented:
- Students can list homework even when they have not joined a classroom. Personal homework remains private by default.
- Capture title, subject, instructions or optional attachment, due date, optional due time and status. Label whether an assignment came from a teacher, student or linked parent. Do not turn a parent suggestion into a teacher-issued task.
- Provide Today, Due tomorrow, Upcoming and Overdue views. Date-only tasks remain date-only: do not invent a midnight deadline or mark them late at the start of their due date.
- A Walk me through it action uses only the selected assignment and permitted supporting materials. Start by clarifying the instructions, break the work into manageable steps, offer hints/examples, invite the student's attempt and review it with appropriate uncertainty. Follow class-specific teacher guidance; never expose unreleased answer keys or invent instructions from an unreadable attachment.
- Show a suggested next step and optional study timer. Any workload/time estimate is adjustable and labeled an estimate, not a guaranteed completion time or a source of penalties.
- The AI-dependent walkthrough remains unavailable until real model inference, privacy safeguards and end-to-end testing pass. Ordinary task tracking must work without AI.
- Offer one optional evening digest of unfinished homework due the next calendar day. The student chooses the time, timezone and supported delivery channel. Classroom deadlines retain the school's timezone and display it clearly; convert date-only boundaries consistently.
- In-app Due tomorrow works while using the site. Notifications when the site is closed require an actual consented push/email delivery integration; browser timers alone do not establish that capability. Do not claim that the platform's operator-facing chat reminders notify students.
- Use quiet hours, snooze, opt-out, one-send-per-user/day/channel deduplication and bounded retries. Re-evaluate the assignment before delivery so completed, deleted or rescheduled work does not produce a stale alert. A passed deadline after an outage should not generate a flood of catch-up messages.
- Default lock-screen copy should avoid exposing assignment text, class details or children's names. A generic reminder can lead into an authenticated personal homework view.
- Student-marked done, self-reported submitted and an actual submission received remain separate states. Completing an AI walkthrough or timer must never automatically mark homework finished or submitted.
- Parents may opt into permitted reminders only for properly linked children. Teachers cannot read personal homework lists or tutor chats by default.
- Test timezone/daylight-saving boundaries, date-only tasks, changed due dates, task deletion/completion before send, duplicate jobs, permission revocation and multi-user isolation before calling reminders ready.

## 8. Shared notes, discussions and test reports

Sharing is an explicit action with an audience preview. Recommended audiences: selected collaborators, a classroom, or an approved school community. A platform-wide public library is a separate opt-in publishing feature, not the default meaning of a shared classroom.

The earlier request that “everyone” can see test reports needs an audience decision: recommend the relevant classroom/school, not automatic internet publication of student schedules, identities or private material.

For an explicitly shared item, allow a student-reported “This was on my test” marker. Show provenance and uncertainty; votes are not teacher verification or a prediction of the next test. Keep teacher-confirmed status separate. Limit reports to appropriate released/completed material and provide moderation and removal.

Reports, blocking, spam limits, post deletion and documented moderation are launch requirements for discussion areas. Do not award points for posting supposed exam leaks or for making repeated test-report claims.

## 9. Gamification

Use optional class challenges, activity points and small badges. Class-only leaderboards should use chosen display names and allow opt-out without losing learning functionality. Do not rank publicly by grades or show lists of struggling students.

Define points on the server with per-activity limits, replay protection and versioned scoring rules. Do not trust client-supplied XP totals, browser time or a self-rating as evidence of mastery. Meaningful practice activity can receive credit without pretending every activity is independently verified learning.

No missed-day penalties, paid streak repairs, pressure loops, mandatory races or rewards for excess posting. Teachers can disable competitive features. Personal check-ins remain private and non-punitive.

## 10. Hostinger architecture and security boundaries

Proposed deployment: reverse proxy/TLS → dedicated application/API service → database and private object storage → narrowly scoped background workers as needed.

School subdomains are routing and branding, NOT access control. Every classroom query, file request, download, background job, search result and cache key must enforce tenant and membership boundaries. Personal workspaces need owner/collaborator rules instead of pretending all personal assets belong to a school.

Prefer defense in depth: server-side authorization, tenant-scoped database policies where suitable, explicit role/capability checks and cross-tenant negative tests. Bind an authenticated session to its authorized school context. Use host-only secure session cookies; do not casually share a broad domain cookie across all school sites. Central sign-in should use validated redirects and short-lived exchanges, not arbitrary subdomain token forwarding.

Private files stay out of the public web root. Downloads require authorization or appropriately scoped short-lived grants. Validate file sizes/types, handle hostile documents safely and never place filenames or user content into shell commands.

If sharing a physical server with the owner's assistant or other applications, isolate service accounts, containers, networks, data volumes and secrets. No shared assistant memory/chats/integrations, host mounts, Docker socket or administrator credentials. Resource ceilings must protect the other services. Physical co-location is not a promise of perfect security; assess stronger separation before real school adoption.

Require tested backups/restores, patching, security monitoring, rate limits, credential rotation, incident handling and a clear data-retention/deletion policy. Keep secrets server-side and out of public repositories and browser bundles. Do not claim privacy compliance just because the server is privately hosted.

## 11. Migration and operating rules

The existing Netlify site stores profiles in the browser. A new hostname cannot simply read that origin's saved data. Preserve the old site long enough for a tested encrypted export/import migration; do not delete or silently abandon users' work.

Do not turn an old local profile password into a cloud login credential. Let the user establish the new account and explicitly choose which existing materials to import/sync/share. Preserve source IDs and learning progress where possible.

Set ownership and export rules for a student leaving a class, a teacher leaving a school, archived terms and a school leaving the service. School-managed records may need retention rules different from personal notes; document rather than promise universal immediate deletion.

Before real school deployment, obtain appropriate school/privacy/security review, especially for younger students and family linking. Do not assume all middle-school users are old enough for unrestricted self-service registration, or that a person selecting Teacher can authorize collection for a school.

## 12. Recommended build sequence

1. Confirm ownership/authorization and capacity; design online identity, tenant isolation and migration.
2. Teacher verification, class sections, period codes, enrollment and schedules.
3. Private teacher uploads, reviewed study-set publication and assignments.
4. Personal cloud workspaces and explicit collaboration controls.
5. Authorized family links and parent homework/quiz views.
6. Moderated shared discussions/test reports and optional gamification.

Do not open shared data features before authorization and moderation work. Existing private learning tools can continue during this build.

## 13. Release acceptance tests

- Teacher A cannot read/change another teacher's drafts or an unrelated school.
- A student cannot fetch an unjoined class, another student's results or unreleased keys by changing IDs.
- A parent cannot claim a child by knowing a username or class code.
- Rotating/disabling a join code and revoking membership behave as documented.
- Archived sections cannot silently grant access to a new term.
- Multi-device sharing is exercised with distinct accounts; local-state tests do not prove sharing.
- Revoked sharing, file download authorization, cache isolation and background-worker authorization are tested.
- Parent/student/teacher role combinations do not widen permissions accidentally.
- Duplicate/replayed activity submissions cannot multiply points.
- Local-profile migration retains notes and progress without silently publishing them.
- Public assets contain no operator secrets; the app has no route into private assistant services.
- Backup restoration, moderation reports and deletion/export flows are exercised before launch.
