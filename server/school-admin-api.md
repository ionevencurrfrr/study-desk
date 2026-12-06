# School administration API (workspace, design 15 v2)

All `/api/admin/*` routes require a **verified admin**; others get `403`.

| Method | Path | Body | Result |
| --- | --- | --- | --- |
| GET | `/api/policies` | — | Any signed-in user: `{item:{peerMessaging, headToHead, setSharing}, labels}` (all default `true`). |
| GET | `/api/admin/policies` | — | Same plus `updatedAt`. |
| PUT | `/api/admin/policies` | any of the three booleans, optional `reason` (≤300) | Applies only changed keys; `409` when nothing changes; unknown keys `400`. Writes a `policy_change` audit entry with before/after and reason. |
| GET | `/api/announcements` | — | Any signed-in user: up to 10 active notices whose audience (`everyone`/`students`/`teachers`/`parents`) and campus (`all`/campus id) match the viewer. |
| GET | `/api/admin/announcements` | — | All notices (incl. removed), newest first. |
| POST | `/api/admin/announcements` | `{title, body, audience?, campus?}` | Publishes an in-app notice (no email/push). Audited. |
| DELETE | `/api/admin/announcements/:id` | — | Soft-removes. Audited. |
| GET | `/api/admin/history` | — | Administrative changes only (`admin_verify`, `policy_change`, `announcement_publish`, `announcement_remove`), newest 100. IP addresses and sign-in events are never returned. |

Enforcement: `policyAllows()` is checked by `POST /api/messages/:peerId` (peerMessaging), `POST /api/challenges` (headToHead) and `POST /api/sets/:id/shares` (setSharing); a disabled feature returns `403` with a plain explanation. Existing messages, challenges and shares are not deleted by switching a feature off.

Not implemented: granular per-staff permissions, school calendar/bell/rotation administration and role "portal preview" sandboxes.
