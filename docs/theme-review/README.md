# School-spirit theme review — actual app + entrance 16

**Target:** the working React community app (`src/community/*`), rendered from the production build with a disposable SQLite database and synthetic student, teacher, parent and administrator accounts. The new four-role entrance preview is in `design-review/16-school-spirit-entrance/`. The approved `design-review/01-entrance/` snapshot was not edited.

## Direction applied

- Charcoal/black app frame and sidebar; warm gold independence band, active navigation, focus accents and key actions.
- Cream reading workspace and form surfaces with near-black text, so body copy, tables and inputs stay plain and highly legible.
- Self-hosted **Bangers** only for the StuddyBuddy wordmark and slogan. The wordmark is **Studdy** in cream and **Buddy** in warm gold, with a dark outline and offset shadow.
- Full circular badge from `public/brand/river-dell-badge.svg`: cream ring, black **Hawks Fly Higher** top arc, black **River Dell High School** bottom arc and the existing local River Dell hawk inside. The SVG embeds a resized copy of `public/brand/river-dell-hawk.png`; it is a clean recreation, not a crop of the supplied pass photograph.
- Front pages use the larger badge beside the StuddyBuddy wordmark. Interior pages use the compact badge in a sticky topbar that is present for student, teacher, parent and administrator roles on mobile and desktop; the sidebar also carries a compact badge + wordmark.
- Existing dark-mode control still switches the workspace to a fully dark reading theme; focus colors and contrast are adjusted for each surface.

## Evidence (real app)

Synthetic accounts: `qa.theme.student`, `qa.theme.teacher`, `qa.theme.parent`, `qa.theme.admin` (all verified; password generated per run and never stored).

| Capture | Viewport | File |
|---|---|---|
| Sign-in | 390×844 | `signin-phone.png` |
| Sign-in | 1440×900 | `signin-desktop.png` |
| Sign-in narrow | 320×740 | `signin-320.png` |
| Student home | 390×844 | `student-home-phone.png` |
| Student home, full | 390 wide | `student-home-phone-full.png` |
| Student home | 1440×900 | `student-home-desktop.png` |
| Student home, full | 1440 wide | `student-home-desktop-full.png` |
| Schedule entry (manual) | 390×844 | `schedule-entry-phone.png` |
| Schedule entry (upload) | 390×844 | `schedule-upload-phone.png` |
| Schedule saved | 390×844 | `schedule-saved-phone.png` |
| Schedule entry (edit) | 1440×900 | `schedule-entry-desktop.png` |
| Personal classes, Now & next | 390 / 1440 | `student-schedule-phone-full.png`, `student-schedule-desktop-full.png` |
| Dark mode | 390 wide | `student-home-dark-phone.png` |
| Logo lockups | close-up | `logo-lockup-hero.png`, `logo-lockup-sidebar.png` |
| Full circular badge | 600×600 | `school-badge-large.png` |
| Student / teacher / parent / admin topbar | 390×844 | `header-<role>-phone.png`, `portal-<role>-phone.png` |
| Student / teacher / parent / admin topbar | 1440×900 | `header-<role>-desktop.png`, `portal-<role>-desktop.png` |
| Sticky mobile header while scrolled | 390×844 | `header-student-phone-sticky.png` |
| Narrow topbar | 320×740 | `header-student-320.png` |

New entrance preview: `entrance-phone.png` (390×844), `entrance-desktop.png` (1440×960), `entrance-phone-selected.png` (selected-state boundary). Source: `design-review/16-school-spirit-entrance/index.html`; verification: `node design-review/16-school-spirit-entrance/verify.mjs`.

## Verification results

- `npm test -- --maxWorkers=1`: **53 test files, 294 tests passed**.
- `npm run test:community`: **11 real-browser checks passed**, including pending access, assignments, family approval, Friends navigation, messaging, challenges and mobile/desktop rendering.
- `npm run test:server`: **161 server tests passed**.
- `npm run build`: TypeScript + Vite production build passed.
- `capture-app.mjs`: all 10 real-app checks passed, including sticky-header positioning and the compact badge in every role's mobile and desktop header (plus 320px); no page errors, failed requests or external requests.
- Contrast recorded in `results.json`: auth heading 16.43:1, auth muted copy 6.83:1, auth primary button 8.83:1, dark welcome copy 15.86:1.
- Real manual schedule entry persisted `Period 1: Synthetic Biology` and displayed it in Now & next. Upload and manual tabs both render on the themed dialog.
- Entrance `verify.mjs`: four roles fit at 390×844, 1440×960 and 320×740; local badge/font loaded; no external requests, page errors or overflow; selecting a role explicitly states it grants no access.
- Raw command logs: `build.log`, `capture-app.log`, `entrance-verify.log`; structured app results: `results.json`.

## Boundaries

- Independent student project; this is not River Dell School District endorsement or a school-operated service.
- Branding/logo colors are a requested visual direction. Public use of the hawk still needs appropriate school permission. The circular badge is a clean recreation of the supplied reference; the obscured source artwork and the pass photograph were not reused or claimed as recovered.
- No server, database, permissions, PeersPanel/social backend or multi-tenant self-service branding work was changed here. `ideas/self-service-school-branding.md` remains a note, not current scope.
- All 01-entrance files are preserved; 16 is an additional preview.
