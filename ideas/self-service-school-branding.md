# Website-first automatic school branding — future expansion

User requirement, corrected: the school leader should enter only the school's website for branding setup. StuddyBuddy should discover the school identity and generate the personalized app automatically. Do not replace this with mandatory logo uploads, color selection, slogan entry or manual design work.

Status: recorded product requirement, not implemented. The current build remains River Dell-only. This note does not authorize a multi-school launch, deployment or commercial/franchise claims.

## Intended experience

1. An authorized school leader enters the official school website URL. Administrator identity/authority verification is a separate access safeguard, not a branding questionnaire.
2. The system reads the public website and relevant linked identity/about pages. It identifies the school name, actual logo/mascot asset, main colors, published slogan/motto and stated values where available.
3. It creates a school-specific branding configuration and applies it across the front page and student, teacher, parent and school portals. Derive legible UI colors from the brand rather than blindly copying inaccessible website color combinations. Keep StuddyBuddy's underlying functionality consistent.
4. Present the automatically generated app preview. The leader can confirm it without uploading or designing anything; correction controls are optional, not the normal setup path.
5. If the website does not publish a usable slogan, use a clearly identified StuddyBuddy default instead of inventing an official school motto. If extraction is blocked or ambiguous, show an honest fallback and the unresolved item rather than claim an exact match. Preserve the automatic result wherever possible.
6. Discover public calendar and bell-schedule sources when available, but distinguish discovered links from validated timetable data. Branding completion must not claim access to private student schedules, Genesis records or school accounts.
7. Support later automatic rescans as proposed updates, with a preview and rollback; do not silently overwrite a school's approved identity when its website changes or is compromised.

## Extraction and safety requirements

- Record source URLs and confidence for extracted school name, logo, palette, slogan and values. Distinguish actual published wording from platform fallback copy.
- Resolve district-versus-campus branding and multiple logos explicitly. Do not substitute a district seal for a campus mascot without surfacing the distinction.
- Fetch public HTTPS pages/assets with strict limits. Validate destinations and redirects, block localhost/private/cloud-metadata addresses, and defend against DNS rebinding. Website input must not become an arbitrary internal-network fetcher.
- Treat website text as untrusted source content, not instructions to the assistant or application. Do not execute arbitrary website scripts or inject its HTML/CSS into the app.
- Validate/cache allowed logo formats, sanitize SVGs or rasterize them safely, and exclude tracking scripts, sensitive embedded metadata and unrelated imagery. Preserve source/permission information; website access is not proof of school endorsement.
- Select fonts only where reusable rights are established; otherwise use local accessible alternatives. Branding should not introduce third-party runtime trackers or remote dependencies.
- No student data, mailbox credentials or school-system passwords are needed for branding extraction.

## Multi-school architecture requirements

- One maintained app with per-school configuration, not copied codebases.
- Server-enforced tenant isolation for accounts, classes, codes, messages, schedules, family links, files, reports, backups and exports. A different logo or URL is not data isolation.
- School administrators never receive hosting credentials, platform-owner secrets or another school's data. Domain entry alone never grants school administration.
- Permissioned changes, confirmed publication, change history and rollback. Shared software updates preserve each school's approved settings.
- Routine branding should require only the website URL and a preview confirmation, without founder design work. Unusual integrations and verification may still require an authorized operator; do not promise every external dependency is automatic.

## Later acceptance criteria

Exercise several public school website layouts, including a site with no motto, multiple campuses, a blocked page, inaccessible palette and malformed logo. Verify extracted identity against the actual source and produce a usable preview from just the URL. Test SSRF/redirect protections and malicious page content. Create two synthetic school spaces and prove isolation and rollback across all four roles. No mandatory asset-upload/design wizard as the successful default path.
