# School-day scheduling and principal-pitch notes

Status: design approved; live school timetable and calendar integration not implemented.

## Intended deterministic schedule pipeline

1. An authorized school administrator supplies or approves date-to-letter-day mappings and calendar exceptions, separately for high and middle school. A school-approved calendar feed/import could reduce upkeep; no feed has been verified or connected. Do not infer the date's letter by blindly cycling weekdays.
2. Versioned bell templates define actual start/end boundaries, period rotation/drop order, lunch groups, passing time, delayed openings and shortened days. Do not derive every interval from one duration.
3. Each student's confirmed classes map to timetable periods and their lunch group. Section codes may establish membership, but codes alone do not determine the rotation calendar or lunch assignment. Any roster/SIS connection needs separate school approval; do not collect school-system passwords.
4. Use America/New_York and a trusted server clock to resolve today's schedule. Compute remaining time from the actual end timestamp; recompute on tab wake. Show passing time, lunch or school finished accurately. No AI or location tracking is needed.
5. If the calendar/template/student mapping is unknown, stale or conflicting, suppress confident class/day claims and ask for correction. Display scheduled class, not verified attendance. Allow permissioned school overrides and record their changes.
6. Test school-confirmed rotation templates, exceptions, holiday/weekend behavior, both lunch groups, term changes, overnight/DST boundaries, missing mappings and device-clock skew against school-approved examples before a pilot.

## Evidence and limitations

- Official River Dell HS information page: https://rdhs.riverdell.org/page/information . Retrieved search content links Bell Schedules and Calendars and asks how the rotating schedule works. The incoming-students page links a Rotation/Drop Bell Schedule. This turn did not verify the actual timetable values or dated letter-day calendar. School confirmation remains required; do not apply high-school rules to middle school.
- Saturn official web app: https://web.joinsaturn.com/ . Search retrieval describes Saturn for Web, and an unauthenticated HTTP fetch returned its Saturn page shell. We have not exercised its authenticated web product or verified feature parity. Do not claim Saturn is phone-only, unused, or universally rejected by schools.
- User-supplied laptop photo shows Portrait of a Graduate values. Intended product links to those values are proposals, not evidence of grade improvements or school endorsement. Do not reproduce device identifiers from the photo.

## Optional later idea: email-draft coach

The user floated an email checker as a communication aid. Not implemented or committed scope. Prefer a voluntary pasted-draft clarity/tone helper with explanations; no inbox access, mailbox credentials, automatic sending or school email integration without a separate approval. Keep this out of the current-feature claims in the principal pitch.

Canonical updated brief: docs/principal-notes-scheduling.html. scripts/principal-pdf.mjs builds the one-page PDF. No public copy has been republished.
