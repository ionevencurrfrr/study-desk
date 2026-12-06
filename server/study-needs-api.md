# Study needs (optional student setup) API

Approved design 02. Three optional questions; private to the student.

- `GET /api/me/study-needs` → `{item: {subjects, difficulties, starts, status, updatedAt} | null, options, notice}`. Students only (403 for other roles, 401 anonymous). Reading never creates a record.
- `PUT /api/me/study-needs` body `{subjects?, difficulties?, starts?, status?: 'completed'|'skipped'}`. Values must come from `options`; duplicates collapse; unknown fields are rejected. `skipped` clears all answers.
- `DELETE /api/me/study-needs` removes the record.

No teacher, parent or admin route reads the `studyNeeds` collection. Answers are self-described preferences, not a diagnosis or "learning style", and nothing is inferred from them automatically.
