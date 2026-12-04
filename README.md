# Study Desk

Standalone, local-first study application. React + TypeScript + Vite. No backend, account service, analytics, advertising, billing or AI API key. This build offers **source-based study tools, not generative AI**.

## Next-version scope (not implemented)

See [ROADMAP.md](ROADMAP.md) for the consolidated River Dell-only community plan, first-release essentials, later paid-school add-ons and explicitly deferred ideas. [PRODUCT.md](PRODUCT.md) defines the connection-first experience; [TEACHER-CLASSROOM-PLAN.md](TEACHER-CLASSROOM-PLAN.md) contains supporting workflow details. These documents do not turn this local-first build into a shared platform. Online accounts, classrooms, peer messaging/challenges, parent/school portals, attendance and recording are not implemented. No deployment, DNS change, purchase or deploy-key setup is part of the planning update.

## Run and maintain

Use a supported Node.js release compatible with the locked dependencies.

```sh
npm ci
npm run prepare:assets
npm test
npm run build
npm run preview -- --port 4177
```

Open the preview address printed by Vite. Do not open index.html directly with file://. HTTPS or localhost is required for browser cryptography. Run `node scripts/browser-check.mjs` against port 4177 after installing Playwright Chromium with `npx playwright install chromium --only-shell`.

Build output is `dist/`. Host that directory on an ordinary static HTTPS host. For a GitHub Pages repository subpath, build with `npm run build -- --base=/REPOSITORY/`. Vite's BASE_URL is used for OCR/PDF assets. No runtime needs this development machine or any assistant account.

## Short notes and vocabulary

Word–meaning pairs such as `agua = water`, short colon pairs and short factual definitions now work without a minimum paragraph length. Vocabulary preserves the supplied spelling, accents, gender forms, parentheses and semicolon-separated meanings. A vocabulary list can supply up to 500 cards per document; quiz sessions use up to 50 entries. Every supplied semicolon-separated meaning is accepted, and multiple-choice distractors avoid overlapping listed meanings. A single pair uses typed recall rather than invented distractors. Bare topic names still need a meaning or factual note; no dictionary lookup or generative AI is implied.

On opening a saved profile or backup, supported concepts are recovered from existing source text without rewriting the notes or removing progress. Guest users must copy their text before reloading because guest sessions are temporary. Regression tests use synthetic fixtures; private user reproductions are not published.

## Study countdown

Study screens and Test Recap practice now include a countdown, not the home page. It starts with the session and offers 1–60 minute choices, pause/resume, restart and a five-minute extension. The countdown uses a deadline so delayed browser callbacks do not add time. It continues across tab switches unless paused; expiry shows a message without clearing answers or ending these sessions. In the main study tools, pausing also pauses recorded active study time; restarting the countdown does not reset that recorded total. Leaving or reloading the study screen starts a fresh timer. Cram mode retains its existing timed-session behavior.

Unit and real-browser checks cover controls, expiry after delayed callbacks, retained answers and completion. Shared notes/discussion spaces and generative AI remain outside this release.

## Answer help and session recaps

Quiz feedback now identifies a source-backed mismatch, shows the relevant answer or source steps, and gives a tip for similar questions. Recognized straight-line examples include a coefficient/constant walkthrough; unsupported subjects use source comparison rather than invented reasoning. Keyword-only answers explicitly warn that meaning was not judged. Exact checks retain math signs and operators. Feedback stays tied to the submitted question even when adaptive difficulty changes.

Finished study sessions show actual answer-check totals, study time, consistently matched ideas, missed checks to review and supportive messages. Empty sessions receive no percentage grade. Flashcards label their results as self-ratings. Test Recap practice also includes encouragement while retaining its checked-key-only comparisons. These are study aids, not official grades or AI tutoring.

## Daily check-in

The desk includes a private daily study plan: a short goal and a planned study time. A second check-in on the same device-calendar day edits that day, rather than adding another entry. An open tab notices midnight or a returning browser tab. Check-ins are not measured study time and do not add grades or streak penalties.

Saved profiles include check-ins in their encrypted local data and encrypted backups. Guest check-ins are temporary. Students can remove today’s entry or clear all check-ins in Settings; the profile keeps at most 366 entries. Tests cover same-day edits, local-midnight rollover, encrypted persistence/backups, profile isolation and deletion. Mobile browser layout and the actual save/reload flow were exercised; physical-device checks remain outstanding. Shared notes and online discussions are not included in this release.

## Test Recaps

Open **Test recaps** in navigation or **Create a test recap** on the desk. Type remembered questions and optional answers, generate an editable recap, check the wording, and save. Question detection organizes supplied text; it does not use AI or invent an answer key. Notes-only input is retained without fabricating questions.

Practice hides answer keys and notes, shows supplied choices, and compares only answers marked as checked by the student. Matching ignores case and extra spaces; it is not semantic grading or proof of correctness. Unknown answers are excluded. Recaps are private to the current local profile and included in its encrypted backup. Guest recaps are temporary. Text downloads are unencrypted and contain answers. This release has no public feed, shared classroom database or cloud sync.

Release verification: actual Chromium flow covers generation, review, save/reload, profile isolation, hidden keys, visible choices, checked-key matching, unverified-answer exclusion, retakes, text export and deletion after reload. Mobile-width and dark-theme screens were inspected; physical phone testing is still outstanding. The unfinished generative AI is excluded from this release.

## Implemented

- Optional, one-question-at-a-time learning-profile onboarding; editable preferences.
- Encrypted local browser profiles, locking, encrypted backup export/import, deletion, ephemeral guest mode.
- Local PDF text, scanned PDF/image English OCR, DOCX, PPTX and text extraction, progress/cancellation, editable review before saving.
- Evidence-linked concept extraction, source lookup tutor, study prompts and mnemonic cues.
- Flashcards, five question formats, mixed-format practice tests, notes, chapter excerpts, local-voice speech and printing.
- Performance-based review priorities, spaced practice, cram budgets, real active-time tracking, session history and upcoming tests.
- Responsive interface, light/dark themes, source viewer, feedback download.

## Verification snapshot

102 automated tests passed. Production build passed. Chromium browser flow passed: guest onboarding; PDF/image OCR/DOCX/PPTX batch extraction and save; flashcard grading; all five quiz formats render from real source concepts; cram start; progress view; 390px mobile layout without horizontal overflow; theme toggle. No page errors or external network requests were observed during that tested flow. These are bounded tests, not an exhaustive audit. The same flow passed on the live GitHub Pages HTTPS deployment, with zero browser page errors and no off-origin requests. Physical iPhone/Chromebook testing remains outstanding.

## Privacy and security boundaries

Saved study content uses AES-GCM and a passphrase-derived key in IndexedDB. Passphrases are not transmitted or stored. A local profile's icon and timestamps are unencrypted. Guest content is not persisted. A shared unlocked session is visible to anyone using it. There is no password recovery. Malicious extensions, compromised devices and known passphrases are outside the protection offered. Browser eviction can remove data; export backups. Deletion cannot remove copies elsewhere or guarantee forensic erasure. Hosting providers may retain standard IP/access logs.

No student cloud accounts are included. Before adding cloud accounts, submissions, analytics, school integrations or under-13 personal-information collection, obtain a qualified COPPA/FERPA/state-law review. This project does not claim legal certification. Do not bypass school security policies. Ask administrators to approve the ordinary educational HTTPS host.

## Current limitations

- Generative AI is **not enabled**. Extractive responses are labeled; they do not paraphrase freely, translate, produce reliable original analogies or provide full literary analysis.
- Short-answer checks use keywords and can misgrade. Matching/true-false are constrained by available source facts. Practice mastery is an estimate, not a school-grade prediction.
- OCR is English-only; handwriting, math notation, complex layouts and poor scans may fail. Review source text. Legacy DOC/PPT must be converted. ZIP and file size limits are enforced.
- No cloud sync or multi-user server accounts; profiles are local to this browser/origin. Guest exports are disabled. Downloaded encrypted backups require the original passphrase.
- Read-aloud requires an installed local voice. On-device AI and physical-device compatibility have not been verified.
- Feedback is downloaded, not sent to an operator. Automatic feedback collection is not implemented.

## Current public website

The verified public website is https://learnstudydesk.netlify.app/ . It is the existing static application, not a separate phone app or a new AI-generated project. Netlify's account is on the Free plan. The provider currently requires a Netlify branding badge on that plan; it was not hidden or bypassed. No paid upgrade was selected.

Live Netlify checks passed: document extraction, image OCR, flashcards, five quiz formats, cram start, mobile layout, dark mode, encrypted profile persistence after reload, and isolation between two profiles. The tested flow produced zero page errors and no off-origin requests; the host does inject its same-origin branding script.

Browser data is origin-specific. Existing users must export an encrypted backup from the previous host and restore it on the new address. The previous site has not been removed or redirected.

For Netlify, `netlify.toml` configures the static build. Current publication is a manual, authorized CLI deployment, not automatic Git sync. Build locally, then deploy only `dist/` with `netlify deploy --dir dist --site learnstudydesk --prod --no-build`. Verify anonymous HTTPS access after publishing; new sites may initially require Netlify login until made public. Never store hosting tokens in source or deployment files.

## Costs and deployment status

No paid APIs, subscriptions, payment processing or paid infrastructure have been configured. Software runs locally at no API cost. The public GitHub Pages HTTPS deployment is verified and uses a public repository. No claim of unlimited or permanently free hosting is made. Review provider limits and commercial-use terms before scaling or introducing monetization. OCR assets are self-hosted and add approximately 27 MB to the deployment, fetched only when used.

The source branch is `main`; the static deployment branch is `gh-pages`. Updating source alone does not publish a new build. Run the tests, prepare assets, build with `--base=/study-desk/`, then publish only `dist/` plus `.nojekyll` to the deployment branch using an authorized Git identity. Exclude the development-only OCR probe from the release. Verify the public release identity and repeat the browser smoke test after publication. Runtime deployment needs no GitHub token in browser files.

## Future development

1. Fix remaining accessibility and persistence edge cases; add browser regression coverage for locked-profile reload/export/import and interrupted saving.
2. Add an optional genuine on-device model with explicit download/memory consent, worker isolation, cancel/lock cleanup, pinned assets, licensing review and real supported-device inference tests. Keep lightweight mode available.
3. Validate teaching usefulness with consenting testers before making learning-outcome claims.
4. Introduce accounts/sync only after privacy/security review, data retention policies and relevant parent/school arrangements.
5. Consider teacher tools and business models only after validation. Review the hosting provider's commercial-use terms before commercialization. No billing is included now.
