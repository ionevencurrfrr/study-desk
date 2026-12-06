# Weekly plan extraction — supported patterns and limits

`src/community/weekly-plan-extract.ts` is a synchronous, deterministic text helper for the
teacher weekly-plan import. It takes page text that the existing local extractors (PDF, DOCX,
PPTX, screenshot OCR, or paste) already produced and returns draft candidates for a teacher to
check. It does not read native `.one` files, call Microsoft/OneNote, upload a document, use a
paid model, or generate text. Every candidate is a literal row from the supplied text, with a
short verbatim excerpt and the page label.

The parser is deliberately conservative: a missing or ambiguous date/time stays `null` with a
warning. It never fills a deadline from the device clock or from a bare section heading.

## API

```ts
import { extractWeeklyPlan, type WeeklyPlanDraftItem } from './weekly-plan-extract';

const result = extractWeeklyPlan(
  [{ label: 'Math 8 page', text: 'Chapter 5 questions — due Wednesday' }],
  '2026-10-05' // Monday, teacher-confirmed
);
// result: { items: WeeklyPlanDraftItem[], warnings: string[] }
```

Item shape (exactly these keys):

```ts
{
  id: string;                 // stable content hash, e.g. "wpi-85d1d0e9"
  kind: 'assignment' | 'assessment' | 'extra-help' | 'topic';
  title: string;
  date: string | null;        // YYYY-MM-DD
  time: string | null;        // HH:mm (24-hour)
  endTime: string | null;     // HH:mm
  location: string;           // "" when not stated
  source: { label: string; excerpt: string };
  warnings: string[];
  included: boolean;          // always true; duplicate rows are merged, not emitted
}
```

`weekStart` must be a real Monday in `YYYY-MM-DD`. An invalid value returns no items and an
explicit warning. Dates are anchored to that week; the device date is never consulted.

## Supported patterns

### Assignments (require an explicit due cue)

| Pattern | Example | Result |
| --- | --- | --- |
| Title then due | `Chapter 5 questions — due Friday` | title `Chapter 5 questions`, Friday of the selected week |
| Due then title | `Due Friday: Chapter 5 questions` | title `Chapter 5 questions` |
| Title line, then bare due line | `Chapter 6 practice` / `Due Friday` | one item; excerpt is both literal lines |
| Label + due | `Homework: worksheet 3 due 10/9` | title `worksheet 3` |
| Submit cue | `Lab report — turn in by Thursday` | assignment due Thursday |

Due cues: `due`, `due by/on/before`, `deadline`, `submit by`, `turn in by`, `hand in by`.
`Not due until Friday` is treated as due Friday; if no title is on that line, the immediately
preceding title line is used.

Supported dates:

- weekday: `Monday` … `Sunday`, `Mon`, `Tue/Tues`, `Wed`, `Thu/Thur/Thurs`, `Fri`, `Sat`, `Sun`
- `this Friday` (selected week), `next Friday` (selected week + 7 days; flagged as outside the week)
- `October 9`, `Oct. 9`, `October 9, 2026`, `9 October`, `9th of October`
- `2026-10-09`
- US `10/9` or `10/9/2026` (month/day)

A date without a year uses the nearest matching year to the selected week (so a January date
in a late-December week resolves to the next year). An explicit date outside the selected week
is kept as written and carries an "outside the selected week" warning — it is not moved.

### Assessments (announced quizzes/tests)

| Pattern | Example |
| --- | --- |
| Label with date | `Quiz: Fractions — Friday, October 9` |
| Subject + test | `Unit 2 test on Thursday` |
| Undated announcement | `Chapter 4 test` (date `null`, warning) |
| Dated day heading | `Tuesday, October 6` then `Quiz: Decimals` |

Recognized words: `quiz`, `test`, `exam`, `assessment`, `midterm`, `final exam`. A day heading
supplies the date only for an announcement below it; it is **not** proof that an assignment is
due that day. `Review for the quiz`, `Study for Friday's quiz`, and `Quiz review` are skipped
and do not create an assessment. A bare `test` used as a verb (`Test the hypothesis`) is
skipped.

### Extra help

Cues: `extra help`, `help session`, `office hours`, `tutoring`, `study session`,
`review session`.

```text
Extra help Tuesday 3:00–4:00 PM in Room 204
Office hours Wednesday 2:30-3:15 pm in the Library
Math help session Thursday 3:00-4:00 in Lab 2
Extra help Friday
```

- Time ranges: `3:00–4:00 PM`, `3:00 PM - 4:00 PM`, `3-4 PM`, `15:00–16:00`, `2:30 to 3:15 pm`.
- A single trailing `PM`/`AM` applies to both ends (common school convention). `11:30–1:00 PM`
  is read as 11:30–13:00.
- A range with no AM/PM and no clearly 24-hour hour stays `null/null` with a warning.
- One stated start time gives `time` and leaves `endTime` null with a warning.
- Location is read only from `Location:`, `in …`, `at …`, or `Room/Rm`. Otherwise `""` plus a
  warning.
- A session with no date/time/location is still returned as a draft with all three warnings so
  the teacher can fix or omit it. It cannot be published as a scheduled event until fixed.

### Topics

```text
Topics this week:
- Fractions and decimals
- Plant cells

Topic: Photosynthesis
```

`Topics:`, `Topic:`, `Topic - …`, `Lesson topic:`, `Today's topic:` and a `Topics this week`
section are supported. Topic dates are always `null`; topics are undated plan items. A blank
line, a day heading, another recognized section, or a due/assessment/extra-help line ends a
topics list. A blank line also ends a day-heading date context, so content after a blank line
needs its own date or heading.

### Negation and duplicates

- `No homework`, `No quiz on Friday`, `There is no test`, `Homework: none`, `No new topics`,
  `No extra help`, and `Extra help is canceled` create nothing. A cancellation line adds one
  page warning telling the teacher to check the original page.
- The same `kind + title + date + time + endTime + location` on a later row is merged. The kept
  item carries `This row appeared more than once; only the first copy was kept.`

## Tested fixture output

The fictitious pages in `src/community/__fixtures__/weekly-plan-pages.ts` are extracted with
`weekStart = '2026-10-05'`. The full test expects these ten items, in order:

| kind | title | date | time | endTime | location |
| --- | --- | --- | --- | --- | --- |
| topic | Equivalent ratios | — | — | — | — |
| assignment | Chapter 5 questions | 2026-10-07 | — | — | — |
| assessment | Quiz: Fractions and decimals | 2026-10-06 | — | — | — |
| extra-help | Extra help | 2026-10-06 | 15:00 | 16:00 | Room 204 |
| assignment | Read pages 120–128 | 2026-10-09 | — | — | — |
| topic | Plant and animal cells | — | — | — | — |
| topic | Diffusion | — | — | — | — |
| assessment | Unit 2 test | 2026-10-08 | — | — | — |
| assignment | Lab report | 2026-10-09 | — | — | — |
| extra-help | Extra help | 2026-10-08 | 14:30 | 15:15 | Lab 2 |

Actual output for four of those items (the fixture run):

```json
[
  {
    "id": "wpi-5e824c78",
    "kind": "topic",
    "title": "Equivalent ratios",
    "date": null,
    "time": null,
    "endTime": null,
    "location": "",
    "source": {
      "label": "Math 8 — Week of October 5 (fictional)",
      "excerpt": "Topic: Equivalent ratios"
    },
    "warnings": [],
    "included": true
  },
  {
    "id": "wpi-85d1d0e9",
    "kind": "assignment",
    "title": "Chapter 5 questions",
    "date": "2026-10-07",
    "time": null,
    "endTime": null,
    "location": "",
    "source": {
      "label": "Math 8 — Week of October 5 (fictional)",
      "excerpt": "Chapter 5 questions — due Wednesday"
    },
    "warnings": [],
    "included": true
  },
  {
    "id": "wpi-6b1d4f67",
    "kind": "assessment",
    "title": "Quiz: Fractions and decimals",
    "date": "2026-10-06",
    "time": null,
    "endTime": null,
    "location": "",
    "source": {
      "label": "Math 8 — Week of October 5 (fictional)",
      "excerpt": "Quiz: Fractions and decimals"
    },
    "warnings": [],
    "included": true
  },
  {
    "id": "wpi-8904c80f",
    "kind": "extra-help",
    "title": "Extra help",
    "date": "2026-10-06",
    "time": "15:00",
    "endTime": "16:00",
    "location": "Room 204",
    "source": {
      "label": "Math 8 — Week of October 5 (fictional)",
      "excerpt": "Extra help 3:00–4:00 PM in Room 204"
    },
    "warnings": [],
    "included": true
  }
]
```

The OCR table fixture (`Assignment` / `Due` columns separated by wide gaps) returns **zero
items** and one warning that the page looks like a multi-column layout. No row is guessed.

## Deliberate limits

- **English only.** Month names and cues are English. US month/day order is assumed for
  `M/D`; `D/M` is not supported.
- **No table or column recognition.** Lines containing a tab, a gap of three or more spaces,
  or two or more `|` characters are skipped and the page is flagged. Re-type those rows or use
  the manual-add flow.
- **No multi-item lines.** One candidate per line except the explicit title-line/bare-due-line
  pattern. `Quiz Friday; project due Monday` is not split.
- **No partial-date guessing.** `end of unit`, `next week`, `after break`, `Day 3`, and
  `TBD` are not dates. They produce a missing-date warning, not a made-up date.
- **Bare weekdays always mean the selected week.** A page written on Thursday that says
  `due Monday` resolves to that week's Monday, not the following Monday. Use `next Monday` for
  the following week (it will be flagged as outside the selected week).
- **Assignments need a due cue.** A title under `Tuesday` with no due cue is not treated as due
  Tuesday. Day headings only date assessments and extra-help sessions.
- **Contradictions stay blank.** A weekday that disagrees with an explicit date, or two
  different explicit dates on one row, leaves `date` null with a warning. No side is chosen.
- **Time needs AM/PM or a 24-hour hour.** `3:00–4:00` stays blank. One trailing meridiem is
  treated as applying to both ends; that convention is disclosed here.
- **Locations are explicit only.** No inference from a room number elsewhere on the page.
- **Topics are always undated** in this version.
- **One page section at a time.** A topics list ends at a blank line or a recognized section or
  task cue.
- **No HTML is produced.** Output fields are plain strings. Callers must render them as text
  (`textContent` / normal React escaping), never as HTML. The parser does not sanitize or
  interpret markup in the source; pass plain text.
- **`included` is always true.** Exclusions and duplicate merging happen in the teacher review
  UI/API, not here.
- **Draft IDs are not security tokens.** They are an FNV-1a hash of normalized content fields
  for stable reimports, with a numeric suffix on collision. Editing a title/date/time/location
  changes the ID; page label and excerpt do not.

## Limits

| Limit | Value | Behavior |
| --- | --- | --- |
| pages per call | 20 | later pages ignored, warning |
| characters per page | 60,000 | page end ignored, warning |
| total characters | 200,000 | later text ignored, warning once |
| items returned | 50 | first 50 kept, warning |
| title | 120 chars | shortened, item warning |
| page label | 120 chars | shortened, warning |
| location | 160 chars | shortened, item warning |
| excerpt | 300 chars | shortened, item warning |

If no candidates are found, the result is empty with
`No due assignments, assessments, extra help or topics were found. Check the page text.` No
sample or placeholder candidates are ever created.

## Verification

`src/community/weekly-plan-extract.test.ts` covers explicit/relative dates, week bounds,
missing dates and times, negation, review-vs-quiz, contradictory weekday/date, multiple dates,
column layouts, duplicates, truncation, stable IDs, source preservation, and the two-page
fictional fixture. Run:

```bash
npx vitest run src/community/weekly-plan-extract.test.ts --maxWorkers=1
npx tsc -p tsconfig.json --noEmit
```

The second command also checks the rest of the app; unrelated UI work may have its own errors.
