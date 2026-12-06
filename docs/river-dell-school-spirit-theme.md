# River Dell school-spirit theme — requested revision

User supplied a black/gold/white River Dell pass as the visual reference and explicitly requested the app adopt that theme, with a StuddyBuddy wordmark paired with the RD hawk on the front page. Ignore the pass's purpose, student fields, date, signature and lunch/library wording. Do not publish the user photograph or personal fields.

Direction: charcoal/black framing, warm gold, cream/white lettering; bold condensed outlined display type; restrained hand-drawn stars/rays/book accents in branding only. Keep ordinary body text, inputs and study content plain/readable. No full-screen faux-paper texture, unreadable distressed text or generic purple/glass UI. Preserve all actual app behavior, permissions, schedule onboarding and approved slogan.

## Persistent badge requirement

User clarified that the full circular badge is required, not just the isolated hawk: top arc **Hawks Fly Higher**, bottom arc **River Dell High School** (the user supplied the obscured wording). Recreate a clean ring around the matched hawk; do not claim to recover pixels hidden by the thumb. Use a large badge with the StuddyBuddy front-page wordmark and a compact version in the shared persistent app header. It must remain visible across student, teacher, parent and administrator sections, including mobile where the sidebar is closed. Verify all-role rendering, route changes, sticky-header behavior and control overlap. Keep existing district/campus labels and independent-project notices separate.

## Local assets

- `public/brand/river-dell-hawk.png`: visually matched RD side-profile hawk, derived from https://image.pngaaa.com/750/6996750-middle.png (discovered at https://www.pngaaa.com/detail/6996750). Only the baked checkerboard was made transparent and empty margins cropped; no wordmark or watermark removed. School approval for public brand use has not been established. Keep the independent-project notice; do not describe this as school endorsement.
- The official current school website uses a different district crest (`https://cmsv2-assets.apptegy.net/uploads/27709/logo/30522/rdcrest-color300.png`), which does NOT match the supplied pass and must not be substituted silently.
- `public/fonts/bangers/Bangers-Regular.ttf` and `OFL.txt`: self-hosted display font and license downloaded from https://github.com/google/fonts/tree/main/ofl/bangers . Use display type only; no runtime font/CDN requests.

## Scope

Apply the theme to actual community app source and branding. Preserve older design snapshots, maintain source/test separation and keep real features honest. No commit, push, deployment, school-account integration or backend behavior changes. Render actual app phone/desktop and current entrance/Today preview if updated. Verify controls, contrast, overflow and local asset requests before handoff.
