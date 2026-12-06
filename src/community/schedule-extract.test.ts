import { describe, expect, it } from 'vitest';
import { buildSavePayload, parseScheduleText } from './schedule-extract';

describe('parseScheduleText', () => {
  it('extracts only explicit period rows and keeps unlabelled fields empty', () => {
    const result = parseScheduleText(`
      Example High School — Trimester 2
      Student: Jordan Vale (fictional)
      Period 1 — Biology — Teacher: Ms. Vega — Room: B-12
      Period 2: Algebra I | Teacher: Mr. Chen | Room: 204
      P3 Studio Art
      4th period: World History
      Lunch: First
    `);

    expect(result.slots).toEqual([
      { period: 1, title: 'Biology', teacher: 'Ms. Vega', room: 'B-12' },
      { period: 2, title: 'Algebra I', teacher: 'Mr. Chen', room: '204' },
      { period: 3, title: 'Studio Art' },
      { period: 4, title: 'World History' }
    ]);
    expect(result.lunch).toBe('first');
    expect(result.warnings).toEqual([]);
  });

  it('does not invent rows from list numbers, headers, standalone periods or out-of-range periods', () => {
    const result = parseScheduleText(`
      Bell schedule
      1. Biology
      2) Algebra I
      Period 3
      Biology
      Period 10 Film
      Period 9 Robotics
      Advisory
      Room 204
    `);

    expect(result.slots).toEqual([]);
    expect(result.warnings.join(' ')).toMatch(/No readable class rows/i);
  });

  it('keeps the first row when the same period appears twice and explains the conflict', () => {
    const result = parseScheduleText(`
      Period 2: Chemistry - Teacher: Dr. Okafor
      Period 2: Physics - Teacher: Ms. Lin
    `);

    expect(result.slots).toEqual([
      { period: 2, title: 'Chemistry', teacher: 'Dr. Okafor' }
    ]);
    expect(result.warnings.join(' ')).toMatch(/Period 2 appeared more than once/i);
  });

  it('supports compact period labels and labelled rooms without guessing an unlabelled column', () => {
    const result = parseScheduleText(`
      P.7 - Concert Band — Room: Music Wing
      Period 8 - Physical Education - Teacher - Coach Lane
      Period 5 | Spanish II | Sra. Ruiz
    `);

    expect(result.slots).toEqual([
      { period: 5, title: 'Spanish II' },
      { period: 7, title: 'Concert Band', room: 'Music Wing' },
      { period: 8, title: 'Physical Education', teacher: 'Coach Lane' }
    ]);
    expect(result.warnings.join(' ')).toMatch(/extra columns/i);
  });

  it('reads lunch only when the text is explicit and never guesses from gaps', () => {
    expect(parseScheduleText('Period 2: Art\nLunch 2').lunch).toBe('second');
    expect(parseScheduleText('Period 2: Art\nLunch: 1st').lunch).toBe('first');
    expect(parseScheduleText('Period 2: Art\nLunch: A').lunch).toBe('unknown');
    expect(parseScheduleText('Period 2: Art\nLunch: A').warnings.join(' ')).toMatch(/Lunch/i);
    expect(parseScheduleText('Period 2: Art\nLunch: First\nLunch: Second').lunch).toBe('unknown');
    expect(parseScheduleText('Period 2: Art').lunch).toBe('unknown');
  });

  it('bounds field lengths instead of silently accepting oversized values', () => {
    const result = parseScheduleText(
      `Period 1: ${'A'.repeat(150)} - Teacher: ${'B'.repeat(100)} - Room: ${'C'.repeat(60)}`
    );

    expect(result.slots[0].title).toHaveLength(120);
    expect(result.slots[0].teacher).toHaveLength(80);
    expect(result.slots[0].room).toHaveLength(40);
    expect(result.warnings.join(' ')).toMatch(/shortened/i);
  });

  it('returns an honest empty result for empty OCR text', () => {
    expect(parseScheduleText('')).toEqual({
      slots: [],
      lunch: 'unknown',
      warnings: ['No readable class rows were found. Nothing was added.']
    });
  });

  it('does not turn a title containing “room” into a room field', () => {
    const result = parseScheduleText('Period 2: Roommate Skills\nPeriod 4: Classroom Assistance');
    expect(result.slots).toEqual([
      { period: 2, title: 'Roommate Skills' },
      { period: 4, title: 'Classroom Assistance' }
    ]);
  });

  it('does not turn an explicit period-labelled lunch row into a course', () => {
    const result = parseScheduleText('Period 3: Lunch\nPeriod 5: Biology');
    expect(result.slots).toEqual([{ period: 5, title: 'Biology' }]);
    expect(result.lunch).toBe('unknown');
    expect(result.warnings.join(' ')).toMatch(/lunch row was not added/i);
  });
});


describe('buildSavePayload', () => {
  it('trims optional fields, omits blanks and emits exactly the contract keys', () => {
    const payload = buildSavePayload([
      { period: 3, title: '  Biology  ', teacher: '  Ms. Vega ', room: '   ' },
      { period: 1, title: 'Algebra 1' }
    ], 'second', 'manual');

    expect(payload).toEqual({
      slots: [
        { period: 1, title: 'Algebra 1' },
        { period: 3, title: 'Biology', teacher: 'Ms. Vega' }
      ],
      lunch: 'second',
      source: 'manual',
      reviewed: true
    });
    expect(Object.keys(payload).sort()).toEqual(['lunch', 'reviewed', 'slots', 'source']);
    expect(Object.keys(payload.slots[1]).sort()).toEqual(['period', 'teacher', 'title']);
  });

  it('refuses duplicate periods, blank titles and oversized fields', () => {
    expect(() => buildSavePayload([
      { period: 1, title: 'Art' }, { period: 1, title: 'Music' }
    ], 'unknown', 'manual')).toThrow(/only appear once/i);
    expect(() => buildSavePayload([{ period: 2, title: '  ' }], 'unknown', 'manual')).toThrow(/course title/i);
    expect(() => buildSavePayload([{ period: 2, title: 'A'.repeat(121) }], 'unknown', 'manual')).toThrow(/too long/i);
    expect(() => buildSavePayload([{ period: 2, title: 'Art', teacher: 'T'.repeat(81) }], 'unknown', 'manual')).toThrow(/teacher is too long/i);
    expect(() => buildSavePayload([{ period: 2, title: 'Art', room: 'R'.repeat(41) }], 'unknown', 'manual')).toThrow(/room is too long/i);
  });
});
