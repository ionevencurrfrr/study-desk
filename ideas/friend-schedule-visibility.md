# Schedule visibility with friends — next page for review

User request: make it clear that friends can see a shared schedule instead of labeling all schedules “private to you.” Continue one page at a time with actual screenshots and an approval question before advancing.

Status: requested, not implemented. Finish and present the current theme/front-page revision first, then the friend request/chat page, then this bounded schedule-visibility update. Do not merely change a privacy promise while the access behavior still differs.

## Proposed user-facing flow

- On schedule setup/edit, offer a clear visibility choice: Only me / My friends.
- Default existing and newly imported class lists to Only me until the student explicitly enables sharing. Friendship acceptance alone does not enable schedule sharing.
- Label confirmed visibility accurately: “Only you can see your classes” or “Your accepted friends can see your class names and periods.” Show unsaved changes separately until the server confirms them.
- Share only course names and period numbers, not room numbers, teachers, raw screenshots/OCR text, GPS, attendance or live location. Class names/periods are a student-controlled class list, not proof of their current physical location.
- An accepted friend can choose View shared classes. Private/unavailable lists show a neutral unavailable state, not a leaked preview.
- Turning sharing off, blocking, unfriending or losing authorized school membership stops future reads. Pending requests, strangers, other campuses and adult accounts receive no friend-view access.

## Implementation/verification gate

Add an owner-controlled persisted setting and a server-enforced read projection. Revalidate current relationship and visibility on every read; return only approved fields, with no-store responses. Existing records default private. Verify upload/manual entry still saves, reload preserves the chosen setting, explicit sharing works across two synthetic accepted friends, and revocation/block/private mode denies access. Inspect serialized API payloads for room/name-of-teacher/image/location leakage. Prevent stale responses after friend or account changes. Show the finished controls and shared-friend view in phone/desktop screenshots before seeking approval.
