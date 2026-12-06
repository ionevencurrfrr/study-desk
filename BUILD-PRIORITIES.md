# Finish all approved work, core-first

## Current user direction

All screens already reviewed are approved, including requested add-ons. The user corrected the interpretation of “base first”: it means finish the connected foundation in dependency order, not cancel, indefinitely defer or seek reapproval for already approved work. `APPROVED-SCOPE-STATUS.md` records the current implementation audit.

## Completion order

1. Integrate the approved entrance, role landing and optional student setup into the real app. Preserve authentication, recovery, scope checks, theme and persistent school badge.
2. Connect the approved student/teacher classroom, study, practice, assignment and feedback screens to the working APIs. Complete one cross-account learning path with persistence and revocation tests.
3. Complete the approved student Today/schedule experience using validated calendar/bell/rotation and personal class mappings. Imported classes alone must not produce invented letter days or times.
4. Integrate the approved parent home/oral-practice flow and full school administration workspace. Keep class/family permissions and private-data boundaries.
5. Finish the requested extensions: reviewed material-to-study generation, friend-visible class lists, weekly-plan/OneNote import, and remaining extra-help/reminder integration. Keep functional/deployment limits explicit. Email coaching remains a discussed addition, not an existing implemented screen.
6. Run regression, real browser, persistence, permissions and responsive checks on the combined app. Report completed pages with screenshots as implementation evidence, not another request to approve the same design.

Steps may share engineering prerequisites, but do not substitute new prototypes for requested implementation. Preserve all existing work; do not delete already built add-ons. Newly invented features outside the requested scope should not distract from completion.

## Future expansion

Website-first automatic school branding and isolated multi-school operation remain the user's future expansion requirement. They are not silently removed, and are not a prerequisite to completing the current River Dell release.

## Completion and external gates

Design approval is already established for reviewed screens. Working implementation requires real UI/API/storage behavior and tests. Live school-system access, provider configuration, device-delivery verification, public deployment and school authorization remain separate. Do not claim the entire app is complete from passing component tests or static previews.

## Status after the ClassAmigo `v2` integration

Steps 1, 2 and 4 are integrated in the real app (entrance/role landing/setup; student/teacher classroom, study, practice, assignment and feedback screens; parent home/oral practice; admin workspace). Step 3 is integrated only as far as validated data allows: Today uses configured class meeting times and never invents letter days. Step 5 remains partly open (see `APPROVED-SCOPE-STATUS.md`). Step 6: `npm run check` and `npm run test:community` pass locally; physical-device and school review remain.
