import { describe, expect, it } from 'vitest';
import { englishWeekPages, negationPage, ocrColumnPage } from './__fixtures__/weekly-plan-pages';
import { extractWeeklyPlan } from './weekly-plan-extract';

const WEEK = '2026-10-05'; // Monday, 2026-10-05 through Sunday, 2026-10-11

describe('extractWeeklyPlan input guards', () => {
  it('returns an honest empty result when no pages are provided', () => {
    expect(extractWeeklyPlan([], WEEK)).toEqual({
      items: [],
      warnings: ['No plan text was found. Nothing was added.']
    });
  });

  it('rejects a week start that is not a Monday without inventing dates', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Math page', text: 'Chapter 5 questions due Friday' }],
      '2026-10-06'
    );

    expect(result.items).toEqual([]);
    expect(result.warnings.join(' ')).toMatch(/valid Monday/i);
  });

  it('returns no items for pages whose text is only whitespace', () => {
    const result = extractWeeklyPlan([{ label: 'Empty page', text: '   \n\n  ' }], WEEK);
    expect(result.items).toEqual([]);
    expect(result.warnings).toEqual(['No plan text was found. Nothing was added.']);
  });
});

describe('weekday-relative dates and week bounds', () => {
  it('anchors bare weekdays to the confirmed week instead of the device date', () => {
    const result = extractWeeklyPlan(
      [
        {
          label: 'Week plan',
          text: [
            'Problem set due Wednesday',
            'Reading response due Monday',
            'Exit ticket due Sunday',
            'Lab report due next Monday'
          ].join('\n')
        }
      ],
      WEEK
    );

    expect(result.items.map((item) => [item.title, item.date])).toEqual([
      ['Problem set', '2026-10-07'],
      ['Reading response', '2026-10-05'],
      ['Exit ticket', '2026-10-11'],
      ['Lab report', '2026-10-12']
    ]);
    expect(result.items[3].warnings.join(' ')).toMatch(/outside the selected week/i);
  });

  it('infers a nearby year for month/day dates around New Year', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Winter plan', text: 'Reading log due January 5' }],
      '2026-12-28'
    );

    expect(result.items[0].date).toBe('2027-01-05');
    expect(result.items[0].warnings.join(' ')).toMatch(/outside the selected week/i);
  });

  it('keeps an explicit date outside the selected week and warns instead of moving it', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Plan', text: 'Chapter 6 questions due October 15' }],
      WEEK
    );

    expect(result.items[0].date).toBe('2026-10-15');
    expect(result.items[0].warnings.join(' ')).toMatch(/2026-10-15 is outside the selected week/i);
  });

  it('leaves a missing due date blank with a warning', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Plan', text: 'Chapter 5 questions due' }],
      WEEK
    );

    expect(result.items).toHaveLength(1);
    expect(result.items[0].date).toBeNull();
    expect(result.items[0].warnings.join(' ')).toMatch(/No due date was found/i);
  });
});

describe('repeated rows and continuation titles', () => {
  it('uses a title-only line immediately above a bare due line', () => {
    const result = extractWeeklyPlan(
      [
        {
          label: 'Plan page',
          text: 'Chapter 6 practice problems\nDue Friday'
        }
      ],
      WEEK
    );

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      title: 'Chapter 6 practice problems',
      date: '2026-10-09',
      source: {
        label: 'Plan page',
        excerpt: 'Chapter 6 practice problems\nDue Friday'
      }
    });
    expect(result.items[0].warnings).toEqual([]);
  });

  it('does not reuse a title that already produced an item', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Plan', text: 'Chapter 6 practice problems\nDue Friday\nDue Monday' }],
      WEEK
    );

    expect(result.items.map((item) => item.title)).toEqual(['Chapter 6 practice problems']);
    expect(result.warnings.join(' ')).toMatch(/without a readable task title/i);
  });

  it('keeps one copy of an identical row and warns on the kept item', () => {
    const result = extractWeeklyPlan(
      [
        {
          label: 'Plan',
          text: 'Chapter 5 questions due Friday\nChapter 5 questions due Friday'
        }
      ],
      WEEK
    );

    expect(result.items).toHaveLength(1);
    expect(result.items[0].warnings.join(' ')).toMatch(/appeared more than once/i);
  });
});

describe('negation and review lines', () => {
  it('does not turn a negated or canceled help session into a meeting', () => {
    const result = extractWeeklyPlan(
      [
        {
          label: 'Plan',
          text: ['No extra help this week.', 'Extra help Friday is canceled.'].join('\n')
        }
      ],
      WEEK
    );

    expect(result.items).toEqual([]);
    expect(result.warnings.join(' ')).toMatch(/cancellation/i);
  });

  it('does not turn negated homework or assessments into items', () => {
    const result = extractWeeklyPlan(
      [
        {
          label: 'Plan',
          text: [
            'No homework this week.',
            'No quiz on Friday.',
            'There is no test on Thursday.',
            'Homework: none'
          ].join('\n')
        }
      ],
      WEEK
    );

    expect(result.items).toEqual([]);
    expect(result.warnings.join(' ')).toMatch(/No due assignments/i);
  });

  it('does not treat review or study lines as a new quiz or a due task', () => {
    const result = extractWeeklyPlan(
      [
        {
          label: 'Plan',
          text: [
            'Review for the unit test on Thursday.',
            "Study for Friday's quiz.",
            'Quiz review: Friday',
            'Test corrections due Friday'
          ].join('\n')
        }
      ],
      WEEK
    );

    expect(result.items.filter((item) => item.kind === 'assessment')).toEqual([]);
    expect(result.items.map((item) => item.title)).toEqual(['Test corrections']);
    expect(result.items[0].kind).toBe('assignment');
  });
});

describe('assessment announcements', () => {
  it('extracts announced quizzes and tests with explicit or weekday dates', () => {
    const result = extractWeeklyPlan(
      [
        {
          label: 'Science page',
          text: [
            'Quiz: Fractions and decimals — Friday, October 9',
            'Unit 2 test on Thursday'
          ].join('\n')
        }
      ],
      WEEK
    );

    expect(result.items).toHaveLength(2);
    expect(result.items.map((item) => [item.kind, item.title, item.date])).toEqual([
      ['assessment', 'Quiz: Fractions and decimals', '2026-10-09'],
      ['assessment', 'Unit 2 test', '2026-10-08']
    ]);
    expect(result.items.every((item) => item.time === null && item.endTime === null)).toBe(true);
  });

  it('uses a dated day heading for a clear assessment below it', () => {
    const result = extractWeeklyPlan(
      [
        {
          label: 'Plan',
          text: 'Tuesday, October 6\nQuiz: Decimals'
        }
      ],
      WEEK
    );

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      kind: 'assessment',
      title: 'Quiz: Decimals',
      date: '2026-10-06'
    });
  });

  it('does not treat a day heading as proof that an assignment is due that day', () => {
    const result = extractWeeklyPlan(
      [
        {
          label: 'Plan',
          text: 'Wednesday\nChapter 5 questions\nRead pages 20–24'
        }
      ],
      WEEK
    );

    expect(result.items).toEqual([]);
    expect(result.warnings.join(' ')).toMatch(/No due assignments/i);
  });

  it('keeps an undated announced assessment but warns that it needs a date', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Plan', text: 'Chapter 4 test' }],
      WEEK
    );

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      kind: 'assessment',
      title: 'Chapter 4 test',
      date: null
    });
    expect(result.items[0].warnings.join(' ')).toMatch(/No date was found for this assessment/i);
  });

  it('removes a linking verb left behind by the date phrase', () => {
    const result = extractWeeklyPlan([{ label: 'Plan', text: 'Quiz is on Friday' }], WEEK);

    expect(result.items[0]).toMatchObject({
      kind: 'assessment',
      title: 'Quiz',
      date: '2026-10-09'
    });
  });

  it('does not read the verb “test” as an assessment', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Lab', text: 'Test the hypothesis in the lab.' }],
      WEEK
    );

    expect(result.items.filter((item) => item.kind === 'assessment')).toEqual([]);
  });

  it('leaves a contradictory weekday and date blank instead of choosing one', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Plan', text: 'Quiz Friday, October 6, 2026' }],
      WEEK
    );

    expect(result.items).toHaveLength(1);
    expect(result.items[0].date).toBeNull();
    expect(result.items[0].warnings.join(' ')).toMatch(/weekday and date disagree/i);
  });
});

describe('extra help sessions', () => {
  it('extracts extra help with a weekday, a clear time range and a location', () => {
    const result = extractWeeklyPlan(
      [
        {
          label: 'Help page',
          text: [
            'Extra help Tuesday 3:00–4:00 PM in Room 204',
            'Office hours Wednesday 2:30-3:15 pm in the Library'
          ].join('\n')
        }
      ],
      WEEK
    );

    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toMatchObject({
      kind: 'extra-help',
      title: 'Extra help',
      date: '2026-10-06',
      time: '15:00',
      endTime: '16:00',
      location: 'Room 204',
      warnings: []
    });
    expect(result.items[1]).toMatchObject({
      kind: 'extra-help',
      title: 'Office hours',
      date: '2026-10-07',
      time: '14:30',
      endTime: '15:15',
      location: 'Library',
      warnings: []
    });
  });

  it('reads a 24-hour range without inventing AM/PM', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Help', text: 'Extra help Monday 15:00–16:00 in Room 110' }],
      WEEK
    );

    expect(result.items[0]).toMatchObject({
      date: '2026-10-05',
      time: '15:00',
      endTime: '16:00',
      location: 'Room 110'
    });
    expect(result.items[0].warnings).toEqual([]);
  });

  it('leaves a range without AM/PM blank and explains why', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Help', text: 'Math help session Thursday 3:00-4:00 in Lab 2' }],
      WEEK
    );

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      kind: 'extra-help',
      title: 'Math help session',
      date: '2026-10-08',
      time: null,
      endTime: null,
      location: 'Lab 2'
    });
    expect(result.items[0].warnings.join(' ')).toMatch(/no AM\/PM/i);
  });

  it('keeps a session with missing time and location but warns about both', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Help', text: 'Extra help Friday' }],
      WEEK
    );

    expect(result.items[0]).toMatchObject({
      kind: 'extra-help',
      date: '2026-10-09',
      time: null,
      endTime: null,
      location: ''
    });
    expect(result.items[0].warnings.join(' ')).toMatch(/start and end time/i);
    expect(result.items[0].warnings.join(' ')).toMatch(/No location/i);
  });

  it('keeps a stated start time and warns that the end time is missing', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Help', text: 'Extra help Tuesday at 3:00 PM in Room 204' }],
      WEEK
    );

    expect(result.items[0]).toMatchObject({
      time: '15:00',
      endTime: null,
      location: 'Room 204'
    });
    expect(result.items[0].warnings.join(' ')).toMatch(/end time was not stated/i);
  });

  it('uses a dated day heading for an extra-help session below it', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Help', text: 'Thursday, October 8\nExtra help 2:00–3:00 PM in Room 10' }],
      WEEK
    );

    expect(result.items[0]).toMatchObject({
      kind: 'extra-help',
      date: '2026-10-08',
      time: '14:00',
      endTime: '15:00',
      location: 'Room 10'
    });
  });
});

describe('lesson topics', () => {
  it('extracts explicit topics and bullet lists under a topics heading', () => {
    const result = extractWeeklyPlan(
      [
        {
          label: 'Topics page',
          text: [
            'Topics this week:',
            '- Fractions and decimals',
            '- Plant cells',
            'Topic: Photosynthesis'
          ].join('\n')
        }
      ],
      WEEK
    );

    expect(result.items.map((item) => [item.kind, item.title, item.date])).toEqual([
      ['topic', 'Fractions and decimals', null],
      ['topic', 'Plant cells', null],
      ['topic', 'Photosynthesis', null]
    ]);
    expect(result.items[0].source.excerpt).toBe('- Fractions and decimals');
    expect(result.items.every((item) => item.warnings.length === 0)).toBe(true);
  });

  it('ends a topics list at a blank line and still reads the next assignment', () => {
    const result = extractWeeklyPlan(
      [
        {
          label: 'Plan',
          text: 'Topics this week:\n- Fractions\n\nChapter 5 questions due Friday'
        }
      ],
      WEEK
    );

    expect(result.items.map((item) => [item.kind, item.title])).toEqual([
      ['topic', 'Fractions'],
      ['assignment', 'Chapter 5 questions']
    ]);
  });

  it('supports dash topic labels and curly apostrophes', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Plan', text: 'Topic - Photosynthesis\nToday’s topic: Cells' }],
      WEEK
    );

    expect(result.items.map((item) => item.title)).toEqual(['Photosynthesis', 'Cells']);
    expect(result.items.every((item) => item.kind === 'topic')).toBe(true);
  });

  it('does not invent topics from a page title or a no-topics statement', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Plan', text: 'Weekly Plan — Math 8\nNo new topics this week.' }],
      WEEK
    );

    expect(result.items).toEqual([]);
    expect(result.warnings.join(' ')).toMatch(/No due assignments/i);
  });
});

describe('ambiguous source layouts', () => {
  it('does not guess column associations and flags the page for manual review', () => {
    const result = extractWeeklyPlan(
      [
        {
          label: 'Scanned table',
          text: [
            'Assignment          Due',
            'Chapter 5 questions          Friday',
            'Quiz                         Monday'
          ].join('\n')
        }
      ],
      WEEK
    );

    expect(result.items).toEqual([]);
    expect(result.warnings.join(' ')).toMatch(/multi-column layout/i);
    expect(result.warnings.join(' ')).toMatch(/No due assignments/i);
  });
});

describe('input and output bounds', () => {
  it('reads at most 20 pages and says so', () => {
    const pages = Array.from({ length: 21 }, (_, index) => ({
      label: `Page ${index + 1}`,
      text: `Task ${index + 1} due Friday`
    }));

    const result = extractWeeklyPlan(pages, WEEK);

    expect(result.items).toHaveLength(20);
    expect(result.warnings.join(' ')).toMatch(/first 20 pages/i);
  });

  it('caps candidates at 50 and discloses the cap', () => {
    const text = Array.from({ length: 55 }, (_, index) => `Task ${index + 1} due Friday`).join('\n');
    const result = extractWeeklyPlan([{ label: 'Long page', text }], WEEK);

    expect(result.items).toHaveLength(50);
    expect(result.warnings.join(' ')).toMatch(/first 50/i);
  });

  it('shortens an overlong title and warns on the item', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Plan', text: `${'A'.repeat(150)} due Friday` }],
      WEEK
    );

    expect(result.items[0].title).toHaveLength(120);
    expect(result.items[0].warnings.join(' ')).toMatch(/shortened to 120/i);
  });

  it('falls back to a numbered page label when the label is empty', () => {
    const result = extractWeeklyPlan(
      [{ label: '', text: 'Chapter 5 due Friday' }, { label: '   ', text: 'Chapter 6 due Monday' }],
      WEEK
    );

    expect(result.items.map((item) => item.source.label)).toEqual(['Page 1', 'Page 2']);
  });
});

describe('stable identifiers and source preservation', () => {
  it('keeps the same ids for an unchanged reimport, regardless of page order', () => {
    const first = { label: 'Page A', text: 'Chapter 5 questions due Friday' };
    const second = { label: 'Page B', text: 'Quiz: Fractions — Monday' };

    const a = extractWeeklyPlan([first, second], WEEK);
    const b = extractWeeklyPlan([first, second], WEEK);
    const reversed = extractWeeklyPlan([second, first], WEEK);

    expect(b.items.map((item) => item.id)).toEqual(a.items.map((item) => item.id));
    expect(
      Object.fromEntries(reversed.items.map((item) => [item.title, item.id]))
    ).toEqual(Object.fromEntries(a.items.map((item) => [item.title, item.id])));
  });

  it('keeps the exact excerpt and page label for each candidate', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Ms. Rivera — Math 8', text: '  Chapter 5 questions — due Friday.  ' }],
      WEEK
    );

    expect(result.items[0].source).toEqual({
      label: 'Ms. Rivera — Math 8',
      excerpt: 'Chapter 5 questions — due Friday.'
    });
  });
});

describe('explicit dated assignments', () => {
  it('extracts an assignment with an explicit due date and preserves its source', () => {
    const result = extractWeeklyPlan(
      [
        {
          label: 'Math page',
          text: 'Chapter 5 questions — due Friday, October 9, 2026'
        }
      ],
      WEEK
    );

    expect(result.items).toHaveLength(1);
    const item = result.items[0];
    expect(Object.keys(item).sort()).toEqual([
      'date',
      'endTime',
      'id',
      'included',
      'kind',
      'location',
      'source',
      'time',
      'title',
      'warnings'
    ]);
    expect(item).toMatchObject({
      kind: 'assignment',
      title: 'Chapter 5 questions',
      date: '2026-10-09',
      time: null,
      endTime: null,
      location: '',
      source: {
        label: 'Math page',
        excerpt: 'Chapter 5 questions — due Friday, October 9, 2026'
      },
      warnings: [],
      included: true
    });
    expect(item.id).toMatch(/^wpi-[0-9a-f]{8}$/);
    expect(result.warnings).toEqual([]);
  });

  it('reads ISO and US month/day dates without inventing a time', () => {
    const result = extractWeeklyPlan(
      [
        {
          label: 'Reading page',
          text: [
            'Read pages 120–128 due 2026-10-07',
            'Vocabulary squares due 10/9'
          ].join('\n')
        }
      ],
      WEEK
    );

    expect(result.items.map((item) => [item.title, item.date])).toEqual([
      ['Read pages 120–128', '2026-10-07'],
      ['Vocabulary squares', '2026-10-09']
    ]);
    expect(result.items.every((item) => item.time === null && item.endTime === null)).toBe(true);
  });
});

describe('complete fictional week fixtures', () => {
  it('extracts topics, assignments, assessments and extra help across two pages', () => {
    const result = extractWeeklyPlan(englishWeekPages, WEEK);

    expect(result.warnings).toEqual([]);
    expect(
      result.items.map((item) => [item.kind, item.title, item.date, item.time, item.endTime, item.location])
    ).toEqual([
      ['topic', 'Equivalent ratios', null, null, null, ''],
      ['assignment', 'Chapter 5 questions', '2026-10-07', null, null, ''],
      ['assessment', 'Quiz: Fractions and decimals', '2026-10-06', null, null, ''],
      ['extra-help', 'Extra help', '2026-10-06', '15:00', '16:00', 'Room 204'],
      ['assignment', 'Read pages 120–128', '2026-10-09', null, null, ''],
      ['topic', 'Plant and animal cells', null, null, null, ''],
      ['topic', 'Diffusion', null, null, null, ''],
      ['assessment', 'Unit 2 test', '2026-10-08', null, null, ''],
      ['assignment', 'Lab report', '2026-10-09', null, null, ''],
      ['extra-help', 'Extra help', '2026-10-08', '14:30', '15:15', 'Lab 2']
    ]);
    expect(result.items[1].source).toEqual({
      label: 'Math 8 — Week of October 5 (fictional)',
      excerpt: 'Chapter 5 questions — due Wednesday'
    });
    expect(new Set(result.items.map((item) => item.id)).size).toBe(result.items.length);
  });

  it('turns the OCR table fixture into no guessed rows but one review warning', () => {
    const result = extractWeeklyPlan([ocrColumnPage], WEEK);

    expect(result.items).toEqual([]);
    expect(result.warnings.join(' ')).toMatch(/multi-column layout/i);
  });

  it('keeps the negation fixture empty', () => {
    const result = extractWeeklyPlan([negationPage], WEEK);

    expect(result.items).toEqual([]);
    expect(result.warnings.join(' ')).toMatch(/No due assignments/i);
  });
});

describe('additional ambiguity and bounds', () => {
  it('leaves the date blank when two different dates appear on one row', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Plan', text: 'Chapter 5 due October 9 and October 12' }],
      WEEK
    );

    expect(result.items[0].date).toBeNull();
    expect(result.items[0].title).toBe('Chapter 5');
    expect(result.items[0].warnings.join(' ')).toMatch(/More than one date/i);
  });

  it('treats “not due until Friday” as a due cue without inventing a title', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Plan', text: 'Chapter 6 questions\nNot due until Friday' }],
      WEEK
    );

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      title: 'Chapter 6 questions',
      date: '2026-10-09'
    });
  });

  it('warns when an assessment date is outside the selected week', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Plan', text: 'Quiz on October 15' }],
      WEEK
    );

    expect(result.items[0].date).toBe('2026-10-15');
    expect(result.items[0].warnings.join(' ')).toMatch(/outside the selected week/i);
  });

  it('warns when an extra-help line has no date context at all', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Plan', text: 'Extra help 3:00–4:00 PM in Room 204' }],
      WEEK
    );

    expect(result.items[0].date).toBeNull();
    expect(result.items[0].warnings.join(' ')).toMatch(/No date was found for this extra-help/i);
  });

  it('shortens an overlong excerpt and discloses it', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Plan', text: `Chapter 5 questions ${'x'.repeat(400)} due Friday` }],
      WEEK
    );

    expect(result.items[0].source.excerpt).toHaveLength(300);
    expect(result.items[0].warnings.join(' ')).toMatch(/source excerpt was shortened/i);
  });

  it('truncates an oversized page and discloses that the end was not read', () => {
    const result = extractWeeklyPlan(
      [{ label: 'Huge page', text: `${'a'.repeat(60_010)}\nChapter 5 due Friday` }],
      WEEK
    );

    expect(result.items).toEqual([]);
    expect(result.warnings.join(' ')).toMatch(/longer than 60,000 characters/i);
  });

  it('discloses the total text limit across pages', () => {
    const pages = Array.from({ length: 4 }, (_, index) => ({
      label: `Part ${index + 1}`,
      text: `${'b'.repeat(59_990)}\nTask ${index + 1} due Friday`
    }));
    const result = extractWeeklyPlan(pages, WEEK);

    expect(result.warnings.join(' ')).toMatch(/200,000 characters in total/i);
  });
});
