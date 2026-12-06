/**
 * Conservative parsing for a schedule screenshot's OCR text.
 *
 * Only rows that explicitly name one of periods 1–8 are accepted. Nothing is
 * invented for a blank period, a bare list number, or an unclear lunch line.
 * The caller always shows these rows for human review before anything is sent.
 */
import { normalizeText } from '../import/util.ts';

export type Lunch = 'unknown' | 'first' | 'second';
export type ScheduleSource = 'manual' | 'screenshot';

export interface ScheduleSlot {
  period: number;
  title: string;
  teacher?: string;
  room?: string;
}

export interface ExtractedSchedule {
  slots: ScheduleSlot[];
  lunch: Lunch;
  warnings: string[];
}

export interface PersonalScheduleItem {
  status: 'new' | 'skipped' | 'saved';
  slots: ScheduleSlot[];
  lunch: Lunch;
  source: ScheduleSource | null;
  updatedAt: string | null;
}

export interface ScheduleSavePayload {
  slots: ScheduleSlot[];
  lunch: Lunch;
  source: ScheduleSource;
  reviewed: true;
}

const PERIOD_PREFIX = /^\s*(?:period|per\.?|p\.?)\s*([1-8])(?![0-9])(?:st|nd|rd|th)?\s*(.*)$/i;
const PERIOD_SUFFIX = /^\s*([1-8])(?![0-9])\s*(?:st|nd|rd|th)\s+period\b\s*(.*)$/i;
const ROOM_LABEL = /\b(?:room|rm)\.?(?=\s|[:\-–—]|$)\s*[:\-–—]?\s*(.+?)(?=\s+[—–-]\s*(?:teacher|instructor|room|rm)\.?\b|$)/i;
const TEACHER_LABEL = /\b(?:teacher|instructor)\s*[:\-–—]\s*(.+?)(?=\s+[—–-]\s*(?:teacher|instructor|room|rm)\.?\b|$)/i;
const LUNCH_LINE = /^\s*lunch\b\s*[:\-–—]?\s*(.*)$/i;

function cleanField(value: string, max: number): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s:;,.|\-–—)\]]+/, '')
    .replace(/[\s:;,.|\-–—(\[]+$/, '')
    .trim()
    .slice(0, max);
}

function cleanTitle(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s:;,.|\-–—)\]]+/, '')
    .replace(/[\s:;,.|\-–—(\[]+$/, '')
    .trim();
}

function lunchFromText(rest: string): Lunch | null {
  if (/^(?:1|1st|first)\b/i.test(rest)) return 'first';
  if (/^(?:2|2nd|second)\b/i.test(rest)) return 'second';
  return null;
}

export function parseScheduleText(text: string): ExtractedSchedule {
  const slots: ScheduleSlot[] = [];
  const warnings = new Set<string>();
  const byPeriod = new Map<number, ScheduleSlot>();
  let statedLunch: Lunch | null = null;
  let lunchTrouble = false;

  for (const rawLine of normalizeText(text).split('\n')) {
    const line = rawLine.replace(/^\s*[•*·>»]+\s*/, '');
    const lunchMatch = line.match(LUNCH_LINE);
    if (lunchMatch) {
      const stated = lunchFromText(lunchMatch[1]);
      if (!stated) lunchTrouble = true;
      else if (statedLunch === null) statedLunch = stated;
      else if (statedLunch !== stated) lunchTrouble = true;
      continue;
    }

    const match = line.match(PERIOD_PREFIX) ?? line.match(PERIOD_SUFFIX);
    if (!match) continue;
    const period = Number(match[1]);
    let rest = match[2].replace(/^[\s:;,.|\-–—)\]]+/, '').trim();
    if (!rest) continue;

    let teacher = '';
    let room = '';

    const roomMatch = rest.match(ROOM_LABEL);
    if (roomMatch) {
      room = cleanField(roomMatch[1], 40);
      rest = rest.replace(roomMatch[0], ' ');
    }
    const teacherMatch = rest.match(TEACHER_LABEL);
    if (teacherMatch) {
      teacher = cleanField(teacherMatch[1], 80);
      rest = rest.replace(teacherMatch[0], ' ');
    }

    const titleParts = rest
      .split(/\s*[|;]\s*/)
      .map(cleanTitle)
      .filter(Boolean);
    if (titleParts.length === 0) continue;
    if (titleParts.length > 1) {
      warnings.add('Some row text had extra columns that were not labelled, so only the course title was kept. Check teacher and room yourself.');
    }

    const originalTitle = titleParts[0];
    if (!/\p{L}/u.test(originalTitle)) continue;
    if (/^lunch(?:\s+break)?$/i.test(originalTitle)) {
      warnings.add('A lunch row was not added as a class. Choose first or second lunch yourself.');
      continue;
    }
    const title = cleanTitle(originalTitle).slice(0, 120);
    if (!title) continue;
    if (originalTitle.length > 120) {
      warnings.add('A long field was shortened to the allowed length. Check it before saving.');
    }
    if (teacherMatch && cleanField(teacherMatch[1], Number.MAX_SAFE_INTEGER).length > 80) {
      warnings.add('A long field was shortened to the allowed length. Check it before saving.');
    }
    if (roomMatch && cleanField(roomMatch[1], Number.MAX_SAFE_INTEGER).length > 40) {
      warnings.add('A long field was shortened to the allowed length. Check it before saving.');
    }

    const previous = byPeriod.get(period);
    if (previous) {
      warnings.add(`Period ${period} appeared more than once. The first row was kept; check it before saving.`);
      continue;
    }

    const slot: ScheduleSlot = { period, title };
    if (teacher) slot.teacher = teacher;
    if (room) slot.room = room;
    byPeriod.set(period, slot);
    slots.push(slot);
  }

  if (slots.length === 0) {
    warnings.add('No readable class rows were found. Nothing was added.');
  }
  if (lunchTrouble) {
    warnings.add('The lunch line was unclear or contradictory. Lunch was left unknown; choose it yourself.');
  }

  return {
    slots: slots.sort((a, b) => a.period - b.period),
    lunch: lunchTrouble ? 'unknown' : statedLunch ?? 'unknown',
    warnings: [...warnings]
  };
}

/** Strip empty optional fields so the PUT body is exactly the documented shape. */
export function buildSavePayload(
  rows: readonly (ScheduleSlot & { title: string })[],
  lunch: Lunch,
  source: ScheduleSource,
): ScheduleSavePayload {
  const seen = new Set<number>();
  const slots: ScheduleSlot[] = [];
  for (const row of [...rows].sort((a, b) => a.period - b.period)) {
    if (!Number.isInteger(row.period) || row.period < 1 || row.period > 8) {
      throw new Error('Each class needs a period from 1 to 8.');
    }
    if (seen.has(row.period)) throw new Error('Each period can only appear once.');
    seen.add(row.period);
    const title = row.title.trim();
    if (!title) throw new Error(`Period ${row.period} needs a course title.`);
    if (title.length > 120) throw new Error(`Period ${row.period}'s course title is too long.`);
    const slot: ScheduleSlot = { period: row.period, title };
    const teacher = row.teacher?.trim();
    const room = row.room?.trim();
    if (teacher) {
      if (teacher.length > 80) throw new Error(`Period ${row.period}'s teacher is too long.`);
      slot.teacher = teacher;
    }
    if (room) {
      if (room.length > 40) throw new Error(`Period ${row.period}'s room is too long.`);
      slot.room = room;
    }
    slots.push(slot);
  }
  return { slots, lunch, source, reviewed: true };
}
