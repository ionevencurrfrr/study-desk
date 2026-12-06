# Teacher Week at a Glance and extra help

Status: weekly-plan import and OneNote connection are proposed, not implemented. The follow-up request for manual extra-help sessions, optional follows, RSVPs and reminders is now in implementation under `EXTRA-HELP-API.md`; do not confuse that with automatic OneNote extraction. User wants students to easily find teacher extra-help hours and deadlines already listed in teachers' OneNote weekly plans. Keep this as one reviewable section; no automatic Microsoft account connection or whole-notebook ingestion.

## Product shape

- Add a **This week** view inside each class, keeping existing Feed / Assigned / Study functions coherent.
- Surface the next confirmed extra-help session for the student's approved classes on the student dashboard, with a See all extra help action. A teacher publishes the time/place or meeting link deliberately; this is not student-location sharing.
- Weekly items include assignment deadlines, announced tests/quizzes, extra-help sessions, and lesson/study topics. Distinguish a topic to cover from work actually due.
- Reuse the existing Assignments records for approved deadline items instead of creating a competing task list. Keep test announcements distinct from assigning a practice quiz.

## Teacher import/review flow

1. Select the owned class/sections and week. Upload or paste only the class's Week at a Glance page: PDF, screenshot or text. Offer direct manual entry for teachers who prefer it.
2. Extract candidate items, preserving the page/section/excerpt for each candidate. This is draft extraction, not publishing or proof of correctness. The existing PDF/OCR helpers do not by themselves implement this structured workflow.
3. Review/edit titles, actual dates, start/end times, recurrence, extra-help location/link, class audience and category. Resolve Friday/after-school/TBD against a confirmed week and school timezone; do not invent missing times or treat daily lesson headings as deadlines.
4. Explicitly publish the reviewed week to approved class members. Show source week, last updated time and any changes. The teacher can cancel or move an extra-help session without editing every student account.
5. Expire dated weekly plans appropriately. Recurring help hours need an effective range and exception/cancellation support; do not silently reuse an old week's hours forever.

## Boundaries and update safety

- Never import the entire notebook by default: exclude private student pages, grades, answer keys and unrelated staff notes.
- A private OneNote link is not authorization to read the notebook. A shared link can open the original but cannot be advertised as synced content without a tested connection.
- For a first version, use OneNote's PDF/print export or screenshots/pasted text. Microsoft documents PDF export/printing. Native .one parsing and automatic OneNote synchronization are not implemented.
- A later Microsoft Graph connection requires signed-in delegated authorization and the school's permitted app setup; the OneNote Graph API does not support app-only authentication. Explain actual permission scope when implementing; a page-selection UI alone does not narrow OAuth scope.
- Import updates should be reviewed as changes. Track source/version and stable item mapping, prevent duplicate assignments/reminders and preserve existing submissions/feedback. Do not silently move deadlines or overwrite manual corrections.
- Schedule notifications only after confirmed publication and explicit user opt-in. No automatic AI judgement of who needs extra help, no public struggling-student list, no attendance or grade claim.

## Sources checked

Microsoft Support: Export notes from OneNote as a PDF — https://support.microsoft.com/en-us/onenote/onenote-help-and-learning/export-notes-from-onenote-as-a-pdf . Documents page export and explicitly states that the PDF is a static snapshot, not a synchronized copy.
Microsoft Learn: Use the OneNote REST API — https://learn.microsoft.com/en-us/graph/api/resources/onenote-api-overview?view=graph-rest-1.0 . Documents authorized delegated access and the absence of app-only authentication.
Only the public documentation was checked; no school account, private notebook or live synchronization was exercised.

## Acceptance before claiming working

Use teacher-authorized or synthetic weekly-plan fixtures. Test text and scanned input, missing dates/times, inconsistent weeks, ambiguous categories, multiple sections and reimports. Verify published records through separate teacher/student sessions, cancellation visibility, authorized access and no unintended student-private content. Do not claim this feature works from a mockup or successful plain-text extraction alone.
