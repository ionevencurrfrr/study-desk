# Personal schedule setup — browser evidence

All names, classes, accounts and images here are fictional. No school password,
real student data or recovery code appears in these files.

## Screens

- `first-login-phone.png` / `add-schedule-card-phone.png` — optional first-login card. Upload screenshot and Enter classes manually have equal prominence; Do this later is an underlined text button. No modal is opened automatically over the recovery-code instructions.
- `review-phone.png`, `review-warning-phone.png`, `review-fields-phone.png`, `review-confirm-phone.png` — local OCR review: preview, explicit warning, editable periods 1–8, lunch, confirmation checkbox and disabled Save until confirmation.
- `saved-phone.png` — private save confirmation.
- `now-next-phone.png` — saved personal classes on Now & next, labelled as separate from official rotation timing, with Edit and re-upload.
- `manual-entry-phone.png`, `manual-entry-fields-phone.png`, `manual-saved-phone.png` — manual path with no file input or OCR, free periods, optional teacher/room, lunch and reload persistence.
- `after-skip-phone.png` — persisted Do this later; Add my classes remains available.
- `fictional-schedule.png` — synthetic source screenshot used for real local OCR.

## Browser smoke

`browser-smoke.json` records the run against the real app server and the
self-hosted Tesseract assets:

- no console errors
- zero external network requests, zero failed requests
- OCR extracted the five explicit period rows and `Lunch: Second` exactly
- first PUT body contains only `slots`, `lunch`, `source`, `reviewed`; no image or OCR text
- saving, reloading and editing a screenshot-backed list persisted across reload
- manual path saved periods 3 and 8 with teacher/room and `First lunch`, then survived reload
- Do this later returned `status: "skipped"` and survived reload, with Add my classes still available

## Screenshot limits

- JPEG, PNG or WebP only, verified by file bytes as well as MIME type
- 10 MiB maximum file size
- 200 px minimum on each side
- 8000 px maximum on either side
- 24,000,000 pixels maximum
- OCR copy is downscaled to at most 3200 px on the long edge

## Integration verification

The initially mismatched empty-list contract is fixed. Explicitly reviewed “no current classes” saves an empty list; unreviewed requests remain rejected. `scripts/schedule-setup-check.mjs` exercises manual save/reload, empty save/reload and real local OCR/review/save against a fresh real server with synthetic accounts. `parent-verification.json` records that run. No live school calendar, Genesis connection or deployment is included.
