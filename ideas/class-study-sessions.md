# Idea: class study sessions

Status: IDEA ONLY — not approved for implementation. Do not add this feature to the current build without a later explicit decision. The user's first instruction was to keep it as an idea, despite also suggesting discretion about integrating it.

Product direction: a River Dell-only learning community, covering high-school and middle-school spaces. Technology that boosts communication and community. This idea does not authorize unrelated-school expansion or claim district affiliation.

## Experience

An approved student deliberately starts a study room for one of their classes, chooses a topic, and opts to make the room discoverable to that class. Other approved classmates may see a card such as:

“Ava and Alex are studying Biology · Join study session”

Names in this example are fictional. Use participants' chosen display names only with appropriate visibility choices.

Joining opens a shared study activity: reviewing a shared set, taking turns asking questions, or practicing a quiz together. Shared flashcards and text would be the initial concept; voice/video are not implied or approved.

## Boundaries to preserve if developed later

- A session card reflects an explicitly started, currently active room—not people merely opening the app or passively browsing.
- Check class membership and room authorization on the server, both at discovery and at join time. Never expose rooms through a global public directory.
- Let participants see the audience before joining. Offer private/invite-only rooms and let hosts close enrollment or end a session.
- No precise location, passive activity tracking, public last-seen status or automatic sharing of private notes.
- Provide mute, leave, block and report controls, capacity limits and appropriate moderation. A blocked user must not gain access via a room invitation.
- Prefer an optional in-app card over repeated push prompts. Users can hide session suggestions without losing study tools.
- End stale rooms and remove their discovery cards; do not advertise disconnected participants as still studying.
- Treat room chat and participant lists as classroom-scoped data with a documented retention policy.
- A future design must define whether cross-campus participation is appropriate; do not silently grant all River Dell users access to every class.

No routes, database tables, UI controls, presence tracking or notifications are implemented by this note.
