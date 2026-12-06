import type { WeeklyPlanPage } from '../weekly-plan-extract.ts';

/**
 * Entirely fictional pages for tests. No real school, class, teacher, or
 * student data is used. Labels mention "fictional" so a reader cannot mistake
 * the sample for a real notebook export.
 */
export const englishWeekPages: WeeklyPlanPage[] = [
  {
    label: 'Math 8 — Week of October 5 (fictional)',
    text: [
      'Example Middle School (fictional)',
      'Math 8 — Week of October 5',
      '',
      'Monday',
      'Topic: Equivalent ratios',
      'Chapter 5 questions — due Wednesday',
      '',
      'Tuesday, October 6',
      'Quiz: Fractions and decimals',
      'Extra help 3:00–4:00 PM in Room 204',
      '',
      'Wednesday',
      'Read pages 120–128 due Friday'
    ].join('\n')
  },
  {
    label: 'Science 7 — Week of October 5 (fictional)',
    text: [
      'Science 7',
      '',
      'Topics this week:',
      '- Plant and animal cells',
      '- Diffusion',
      '',
      'Thursday, October 8',
      'Unit 2 test on Thursday',
      'Lab report due Friday, October 9',
      'Extra help Thursday 2:30–3:15 PM in Lab 2'
    ].join('\n')
  }
];

export const ocrColumnPage: WeeklyPlanPage = {
  label: 'Scanned table (fictional)',
  text: [
    'Assignment          Due',
    'Chapter 5 questions          Friday',
    'Quiz                         Monday',
    'Lab report                   October 9'
  ].join('\n')
};

export const negationPage: WeeklyPlanPage = {
  label: 'Advisory notes (fictional)',
  text: [
    'No homework this week.',
    'There is no quiz on Friday.',
    'Review for the unit test on Thursday.',
    'Quiz review: Friday',
    'Study for Friday’s quiz.'
  ].join('\n')
};
