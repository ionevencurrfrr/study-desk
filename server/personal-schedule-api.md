# Private student schedule onboarding API

Student-only, authenticated, CSRF-protected routes for a confirmed class list
entered manually or transcribed from the student's own screenshot. They are
separate from `GET /api/schedule`, which remains derived only from approved
classroom membership. Saving here creates **no** membership, class, grade,
attendance record or schedule-engine entry.

No image, OCR text, student name, student id or caller-chosen user id is
accepted or stored. The record is keyed by the authenticated account id and is
never readable by another account.

## Item

```json
{
  "status": "new",
  "slots": [],
  "lunch": "unknown",
  "source": null,
  "updatedAt": null
}
```

- `status`: `new` (nothing stored), `skipped` or `saved`
- `slots`: 0–8 rows, sorted by `period`; an explicitly reviewed empty list means no current classes, not an inferred free day
  - `period`: integer 1–8, unique within the list
  - `title`: nonempty trimmed string, max 120
  - `teacher`: optional trimmed string, max 80
  - `room`: optional trimmed string, max 40
- `lunch`: `unknown`, `first` or `second`
- `source`: `manual`, `screenshot` or `null`
- `updatedAt`: ISO timestamp or `null`

## Routes

All require a signed-in **student** account. Unverified students are allowed;
teachers, parents, admins and anonymous callers receive `403`/`401`. Unsafe
methods require the normal session CSRF token.

### `GET /api/me/schedule`

Returns `{ "item": Item }`. A student with no record gets the `new` item and no
row is written.

### `PUT /api/me/schedule`

Body exactly:

```json
{
  "slots": [{"period": 1, "title": "Algebra I", "teacher": "Ms. Vega", "room": "204"}],
  "lunch": "second",
  "source": "manual",
  "reviewed": true
}
```

`reviewed` must be the boolean `true`. Unknown top-level or slot keys are
rejected, including `userId`, `studentId`, `name`, `image`, `ocrText`, `classId`
and `id`. Invalid rows reject the whole request with `400` and leave any
previously saved list unchanged. Success stores only the confirmed fields and
returns the saved `item`.

### `POST /api/me/schedule/skip`

Marks a `new` (or already `skipped`) list as `skipped`. If a saved list exists,
it is returned unchanged and is never erased. Returns `{ "item": Item }`.

### `DELETE /api/me/schedule`

Clears `slots` to `[]`, `lunch` to `unknown`, `source` to `null` and sets
`status` to `skipped`. Returns `{ "item": Item }`.

## Storage

One private `personalSchedules` document per student id:

```json
{
  "id": "<authenticated student id>",
  "status": "saved",
  "slots": [],
  "lunch": "unknown",
  "source": "manual",
  "updatedAt": "2026-12-04T12:00:00.000Z"
}
```

No other fields are written. State persists in SQLite across server restarts.
