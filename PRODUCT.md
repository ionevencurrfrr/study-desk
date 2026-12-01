# Study Desk
Independent, free, local-first educational web app. No connection to the development agent or any private accounts. Generic public identity; no user names, contact data, credentials, private paths or prior projects in source.

Audience: students who prefer short explanations, one concept/question at a time, supportive corrections, spaced review and realistic time-boxed sessions. Public initial release uses encrypted local profiles with optional ephemeral guest mode; no cloud accounts/telemetry/ads/billing.

Primary path: create/unlock local profile -> one-question onboarding -> add permitted material -> review extracted pages -> choose a mode -> answer/receive source-linked feedback -> save progress -> export encrypted backup.

Modes: guided tutor, flashcards, five quiz formats, practice test, extractive smart notes/print, memorization, chapter-based book evidence, adaptive timed cram (5/10/15/20/30/45/60 minutes), subjects and dashboard. Optional WebGPU AI must really run locally or clearly fall back; no simulated generation. Static deterministic fallback clearly labeled, never claims AI understanding or perfect answer grading.

Privacy: separate encrypted IndexedDB vaults, password keys only in memory, shared-device warning, lock/switch/delete, encrypted export/import, no uploaded source sent to server. Optional model download explicit consent and metadata notice. OCR language assets and workers self-hosted. Local speech voices only by default.

Limits: no guarantee of permanent provider terms, handwriting OCR needs review, legacy DOC/PPT must export modern/PDF, model hardware/network restrictions disclosed, no bypasses, no grade/mastery diagnosis or teacher-accuracy promise.

Acceptance: real PDF/image/DOCX/PPTX extraction; actual OCR; quiz scoring/feedback; adaptive selection/cram updates; encryption/isolation/reload/import/tamper tests; desktop/mobile browser tests; successful static build, publicHTTPS deploy and live workflow test. Distinguish viewport tests from physical hardware testing. Hosting auth is the only user handoff when essential.
