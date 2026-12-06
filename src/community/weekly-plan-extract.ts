/**
 * Conservative, source-preserving extraction of a teacher's weekly plan.
 *
 * This module reads text that the existing local extractors (PDF, DOCX, PPTX,
 * OCR paste) already produced. It does not call a model, a network API, or a
 * parser for native OneNote files, and it never invents a deadline or a time.
 * Every candidate keeps the page label and a short verbatim excerpt so a
 * teacher can check it before publishing.
 *
 * Supported patterns and limits are documented in docs/weekly-plan-extraction.md.
 */
import { normalizeText } from '../import/util.ts';

export type WeeklyPlanItemKind = 'assignment' | 'assessment' | 'extra-help' | 'topic';

export interface WeeklyPlanSource {
  label: string;
  excerpt: string;
}

export interface WeeklyPlanDraftItem {
  id: string;
  kind: WeeklyPlanItemKind;
  title: string;
  date: string | null;
  time: string | null;
  endTime: string | null;
  location: string;
  source: WeeklyPlanSource;
  warnings: string[];
  included: boolean;
}

export interface WeeklyPlanExtraction {
  items: WeeklyPlanDraftItem[];
  warnings: string[];
}

export interface WeeklyPlanPage {
  label: string;
  text: string;
}

export const WEEKLY_PLAN_LIMITS = {
  maxPages: 20,
  maxPageChars: 60_000,
  maxTotalChars: 200_000,
  maxItems: 50,
  maxTitleChars: 120,
  maxLabelChars: 120,
  maxExcerptChars: 300,
  maxLocationChars: 160
} as const;

const MS_PER_DAY = 86_400_000;
const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday'
] as const;

const MONTHS: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12
};

const MONTH_PATTERN =
  'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const WEEKDAY_PATTERN =
  'mon(?:day)?|tue(?:sday|s)?|wed(?:nesday)?|thu(?:rsday|rs|r)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?';

const ISO_DATE = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g;
const MONTH_DAY = new RegExp(
  `\\b(${MONTH_PATTERN})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`,
  'gi'
);
const DAY_MONTH = new RegExp(
  `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_PATTERN})\\.?(?:,?\\s+(\\d{4}))?\\b`,
  'gi'
);
const NUMERIC_DATE = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?\b/g;
const WEEKDAY = new RegExp(`\\b(?:(next|this)\\s+)?(${WEEKDAY_PATTERN})\\b`, 'gi');

const DUE_CUE_DETECT =
  /\b(?:due(?:\s+(?:by|on|before))?\b|deadline\b|(?:submit|turn\s+in|hand\s+in)\s+(?:by|on|before)\b)/i;
const DUE_CUE_REMOVE =
  /\b(?:due(?:\s+(?:by|on|before))?|deadline(?:\s+is)?|submit(?:\s+by)?|turn\s+in(?:\s+by)?|hand\s+in(?:\s+by)?)\b\s*:?/gi;

const ASSESSMENT_CUE = /\b(?:quiz|test|exam|assessment|midterm|final\s+exam)\b/i;
const ASSESSMENT_IS_VERB = /\b(?:quiz|test|exam)\b\s+(?:your|the|this|whether|if)\b/i;
const REVIEW_OF_ASSESSMENT =
  /\b(?:review|reviewing|study|studying|prepare|preparing|practice|practicing)\b[^.;\n]{0,60}\b(?:quiz|test|exam|assessment)\b/i;
const ASSESSMENT_REVIEW_SUFFIX = /\b(?:quiz|test|exam)\s+(?:review|prep|corrections?|study)\b/i;

const NEGATED_WORK =
  /\b(?:no|none|nothing)\b[^.;\n]{0,80}\b(?:homework|assignments?|quizzes?|quiz|tests?|exams?|assessments?|school|topics?|extra\s+help|help\s+session|office\s+hours|tutoring)\b/i;
const NONE_LABEL = /\b(?:homework|assignment)\s*:\s*(?:none|nothing)\b/i;
const NOTHING_DUE = /\b(?:nothing|none)\b[^.;\n]{0,80}\bdue\b/i;
const CANCELED_LINE = /\b(?:cancel(?:l)?ed|cancellations?|no\s+longer|not\s+happening)\b/i;

const TOPIC_SECTION =
  /^\s*(?:topics?|this\s+week[’']?s\s+topics?|topics\s+(?:for\s+)?this\s+week|lessons?)\s*:?\s*$/i;
const TOPIC_INLINE =
  /^\s*(?:topic|topics|lesson\s+topic|today[’']?s\s+topic)\s*(?::|[-–—])\s*(.+)$/i;
const SECTION_HEADING =
  /^\s*(?:assignments?|homework|assessments?|tests?(?:\s*(?:&|and)\s*quizzes?)?|quizzes?|extra\s+help|help\s+sessions?|schedule|reminders?|notes?)\s*:?\s*$/i;
const BULLET_PREFIX = /^\s*(?:[-*•·–—]|\d+[.)])\s+/;

const EXTRA_HELP_CUE = /\b(?:extra\s+help|help\s+session|office\s+hours|tutoring|study\s+session|review\s+session)\b/i;
const TIME_RANGE =
  /(?<!\d)(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?\s*(?:-|–|—|to|until)\s*(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?(?!\d)/gi;
const TIME_WITH_MERIDIEM = /(?<!\d)(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)(?![a-z])/i;
const TIME_24H = /(?<!\d)([01]?\d|2[0-3]):([0-5]\d)(?!\d)/;
const LOCATION_LABEL = /\blocation\s*:\s*([^,;\n]{1,160})/i;
const LOCATION_IN = /\bin\s+(?:the\s+)?([^,;\n]{2,120}?)\s*$/i;
const LOCATION_AT = /\bat\s+(?:the\s+)?([^,;\n]{2,120}?)\s*$/i;
const LOCATION_ROOM = /\b(?:room|rm\.?)\s*[:#-]?\s*([A-Za-z0-9][\w-]{0,12})\b/i;

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

interface DateHit {
  iso: string;
  index: number;
  end: number;
}

interface WeekdayHit {
  day: number;
  modifier: 'this' | 'next' | null;
  index: number;
  end: number;
}

interface DateReading {
  date: string | null;
  warning: string | null;
  spans: Array<[number, number]>;
  outside: boolean;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function isoDate(date: Date): string {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function makeUtcDate(year: number, month: number, day: number): Date | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

function parseWeekStart(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = makeUtcDate(Number(match[1]), Number(match[2]), Number(match[3]));
  if (!date || date.getUTCDay() !== 1) return null;
  return date;
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * MS_PER_DAY);
}

function weekdayIndex(word: string): number {
  const lower = word.toLowerCase();
  if (lower.startsWith('sun')) return 0;
  if (lower.startsWith('mon')) return 1;
  if (lower.startsWith('tue')) return 2;
  if (lower.startsWith('wed')) return 3;
  if (lower.startsWith('thu')) return 4;
  if (lower.startsWith('fri')) return 5;
  return 6;
}

function inferYear(month: number, day: number, weekStart: Date): Date | null {
  const baseYear = weekStart.getUTCFullYear();
  let best: Date | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const year of [baseYear - 1, baseYear, baseYear + 1]) {
    const candidate = makeUtcDate(year, month, day);
    if (!candidate) continue;
    const distance = Math.abs(candidate.getTime() - weekStart.getTime());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

function collectExplicitDates(text: string, weekStart: Date): DateHit[] {
  const hits: DateHit[] = [];

  for (const match of text.matchAll(ISO_DATE)) {
    const date = makeUtcDate(Number(match[1]), Number(match[2]), Number(match[3]));
    if (!date) continue;
    hits.push({ iso: isoDate(date), index: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
  }

  for (const match of text.matchAll(MONTH_DAY)) {
    const month = MONTHS[match[1].toLowerCase().replace(/\.$/, '')];
    if (!month) continue;
    const day = Number(match[2]);
    const year = match[3] ? Number(match[3]) : null;
    const date = year ? makeUtcDate(year, month, day) : inferYear(month, day, weekStart);
    if (!date) continue;
    hits.push({ iso: isoDate(date), index: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
  }

  for (const match of text.matchAll(DAY_MONTH)) {
    const month = MONTHS[match[2].toLowerCase().replace(/\.$/, '')];
    if (!month) continue;
    const day = Number(match[1]);
    const year = match[3] ? Number(match[3]) : null;
    const date = year ? makeUtcDate(year, month, day) : inferYear(month, day, weekStart);
    if (!date) continue;
    hits.push({ iso: isoDate(date), index: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
  }

  for (const match of text.matchAll(NUMERIC_DATE)) {
    const month = Number(match[1]);
    const day = Number(match[2]);
    let year = weekStart.getUTCFullYear();
    if (match[3]) {
      const raw = Number(match[3]);
      year = raw < 100 ? 2000 + raw : raw;
    }
    const date = makeUtcDate(year, month, day) ?? (match[3] ? null : inferYear(month, day, weekStart));
    if (!date) continue;
    hits.push({ iso: isoDate(date), index: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
  }

  hits.sort((a, b) => a.index - b.index);
  // Drop a shorter overlapping hit (for example a numeric fragment inside a year).
  const unique: DateHit[] = [];
  for (const hit of hits) {
    if (unique.some((other) => hit.index < other.end && other.index < hit.end)) continue;
    unique.push(hit);
  }
  return unique;
}

function collectWeekdays(text: string): WeekdayHit[] {
  const hits: WeekdayHit[] = [];
  for (const match of text.matchAll(WEEKDAY)) {
    const modifier = match[1]?.toLowerCase() === 'next'
      ? 'next'
      : match[1]?.toLowerCase() === 'this'
        ? 'this'
        : null;
    hits.push({
      day: weekdayIndex(match[2]),
      modifier,
      index: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length
    });
  }
  return hits;
}

/**
 * Find at most one unambiguous date on a line. Weekdays are anchored to the
 * teacher-confirmed week; an explicit weekday is checked against an explicit
 * calendar date and left blank when the two contradict each other.
 */
function readDate(text: string, weekStart: Date): DateReading {
  const explicit = collectExplicitDates(text, weekStart);
  const weekdays = collectWeekdays(text);
  const spans: Array<[number, number]> = [
    ...explicit.map((hit) => [hit.index, hit.end] as [number, number]),
    ...weekdays.map((hit) => [hit.index, hit.end] as [number, number])
  ];
  const startIso = isoDate(weekStart);
  const endIso = isoDate(addDays(weekStart, 6));

  const finish = (date: string | null, warning: string | null): DateReading => {
    const outside = date !== null && (date < startIso || date > endIso);
    return { date, warning, spans, outside };
  };

  if (explicit.length > 0) {
    const distinct = new Set(explicit.map((hit) => hit.iso));
    if (distinct.size > 1) {
      return finish(null, 'More than one date appears here. The date was left blank; choose the correct one.');
    }

    const date = explicit[0].iso;
    const statedWeekday = weekdays.find((hit) => {
      if (hit.end > explicit[0].index) return false;
      return /^[\s,]*$/.test(text.slice(hit.end, explicit[0].index));
    });

    if (statedWeekday) {
      const actual = new Date(`${date}T00:00:00Z`).getUTCDay();
      if (actual !== statedWeekday.day) {
        return finish(
          null,
          `The weekday and date disagree: ${WEEKDAY_NAMES[statedWeekday.day]} was stated but ${date} is a ${WEEKDAY_NAMES[actual]}. The date was left blank; correct it.`
        );
      }
    }
    return finish(date, null);
  }

  if (weekdays.length > 0) {
    const distinct = new Set(weekdays.map((hit) => hit.day));
    if (distinct.size > 1) {
      return finish(null, 'More than one weekday appears here. The date was left blank; choose the correct one.');
    }
    const hit = weekdays[0];
    const offset = ((hit.day - 1 + 7) % 7) + (hit.modifier === 'next' ? 7 : 0);
    return finish(isoDate(addDays(weekStart, offset)), null);
  }

  return finish(null, null);
}

function cutSpans(text: string, spans: Array<[number, number]>): string {
  let result = text;
  for (const [start, end] of [...spans].sort((a, b) => b[0] - a[0])) {
    result = result.slice(0, start) + ' ' + result.slice(end);
  }
  return result;
}

function cleanText(value: string): string {
  return value
    .replace(CONTROL_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s:;,.\-–—|]+/, '')
    .replace(/[\s:;,.\-–—|]+$/, '')
    .trim();
}

function cleanTitle(value: string): string {
  return cleanText(
    value
      .replace(DUE_CUE_REMOVE, ' ')
      .replace(/^\s*(?:homework|hw|assignment|task)\s*[:—-]\s*/i, ' ')
      .replace(/\bnot\s+until\s*$/i, ' ')
      .replace(/\b(?:and|or)\s*$/i, ' ')
      .replace(/\b(?:on|by|before|at|for)\s*$/i, ' ')
      .replace(/\b(?:is|are|was|were|will(?:\s+be)?)\s*$/i, ' ')
  );
}

function cleanExcerpt(value: string): string {
  return value.replace(CONTROL_CHARS, ' ').trim();
}

/** Avoid parsing a half-line created by an input bound. */
function truncateAtLineEnd(text: string, max: number): string {
  if (text.length <= max) return text;
  const sliced = text.slice(0, Math.max(0, max));
  const lastBreak = sliced.lastIndexOf('\n');
  return (lastBreak > 0 ? sliced.slice(0, lastBreak) : sliced).trimEnd();
}

interface TimeReading {
  time: string | null;
  endTime: string | null;
  warning: string | null;
  span: [number, number] | null;
}

function meridiemOf(raw: string | undefined): 'am' | 'pm' | null {
  if (!raw) return null;
  const lower = raw.toLowerCase().replace(/\./g, '');
  if (lower === 'am') return 'am';
  if (lower === 'pm') return 'pm';
  return null;
}

function clockMinutes(hourText: string, minuteText: string | undefined, meridiem: 'am' | 'pm' | null): number | null {
  const hour = Number(hourText);
  const minute = minuteText === undefined ? 0 : Number(minuteText);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    return (hour % 12) * 60 + minute + (meridiem === 'pm' ? 720 : 0);
  }
  if (hour < 0 || hour > 23) return null;
  return hour * 60 + minute;
}

function formatClock(totalMinutes: number): string {
  return `${pad2(Math.floor(totalMinutes / 60))}:${pad2(totalMinutes % 60)}`;
}

/**
 * Read one unambiguous start/end pair. A range with no meridiem is left blank
 * unless at least one hour is clearly 24-hour time. A trailing AM/PM applies
 * to both ends, which is the common "3:00–4:00 PM" school convention.
 */
function readTime(text: string): TimeReading {
  for (const match of text.matchAll(TIME_RANGE)) {
    const startHour = Number(match[1]);
    const startMinute = match[2];
    const endHour = Number(match[4]);
    const endMinute = match[5];
    const startMeridiem = meridiemOf(match[3]);
    const endMeridiem = meridiemOf(match[6]);
    const span: [number, number] = [match.index ?? 0, (match.index ?? 0) + match[0].length];

    if (startHour > 23 || endHour > 23) continue;
    if (startMinute && Number(startMinute) > 59) continue;
    if (endMinute && Number(endMinute) > 59) continue;

    if (!startMeridiem && !endMeridiem) {
      const clearly24Hour = startHour >= 13 || endHour >= 13 || startHour === 0 || endHour === 0;
      if (!clearly24Hour) {
        return {
          time: null,
          endTime: null,
          warning: 'The time range has no AM/PM, so the times were left blank. Enter them yourself.',
          span
        };
      }
      const start = startHour * 60 + (startMinute ? Number(startMinute) : 0);
      const end = endHour * 60 + (endMinute ? Number(endMinute) : 0);
      if (end <= start) {
        return {
          time: null,
          endTime: null,
          warning: 'The end time is not after the start time, so the times were left blank.',
          span
        };
      }
      return { time: formatClock(start), endTime: formatClock(end), warning: null, span };
    }

    let start = clockMinutes(match[1], startMinute, startMeridiem ?? endMeridiem);
    let end = clockMinutes(match[4], endMinute, endMeridiem ?? startMeridiem);
    if (start === null || end === null) continue;
    if (end <= start) {
      if ((endMeridiem ?? startMeridiem) === 'pm' && endHour < 12) {
        if (start >= 720) start -= 720;
        else end += 720;
      }
    }
    if (end <= start) {
      return {
        time: null,
        endTime: null,
        warning: 'The end time is not after the start time, so the times were left blank.',
        span
      };
    }
    return { time: formatClock(start), endTime: formatClock(end), warning: null, span };
  }

  const withMeridiem = TIME_WITH_MERIDIEM.exec(text);
  if (withMeridiem) {
    const start = clockMinutes(withMeridiem[1], withMeridiem[2], meridiemOf(withMeridiem[3]));
    const span: [number, number] = [
      withMeridiem.index,
      withMeridiem.index + withMeridiem[0].length
    ];
    if (start !== null) {
      return {
        time: formatClock(start),
        endTime: null,
        warning: 'The end time was not stated for this extra-help session.',
        span
      };
    }
  }

  const twentyFour = TIME_24H.exec(text);
  if (twentyFour) {
    const hour = Number(twentyFour[1]);
    const span: [number, number] = [twentyFour.index, twentyFour.index + twentyFour[0].length];
    if (hour >= 13 || hour === 0) {
      return {
        time: `${pad2(hour)}:${twentyFour[2]}`,
        endTime: null,
        warning: 'The end time was not stated for this extra-help session.',
        span
      };
    }
    return {
      time: null,
      endTime: null,
      warning: 'The time has no AM/PM, so it was left blank. Enter it yourself.',
      span
    };
  }

  return {
    time: null,
    endTime: null,
    warning: 'No start and end time were found for this extra-help session. Add them before publishing.',
    span: null
  };
}

interface LocationReading {
  location: string;
  span: [number, number] | null;
}

function readLocation(text: string): LocationReading {
  const label = LOCATION_LABEL.exec(text);
  if (label) {
    return {
      location: cleanText(label[1]),
      span: [label.index, label.index + label[0].length]
    };
  }
  const inAt = LOCATION_IN.exec(text) ?? LOCATION_AT.exec(text);
  if (inAt) {
    return {
      location: cleanText(inAt[1]),
      span: [inAt.index, inAt.index + inAt[0].length]
    };
  }
  const room = LOCATION_ROOM.exec(text);
  if (room) {
    return {
      location: cleanText(`Room ${room[1]}`),
      span: [room.index, room.index + room[0].length]
    };
  }
  return { location: '', span: null };
}

function isOutsideWeek(date: string, weekStart: Date): boolean {
  return date < isoDate(weekStart) || date > isoDate(addDays(weekStart, 6));
}

/** A heading must be only a weekday and/or a date, with no task text. */
function readDayHeading(line: string, weekStart: Date): DateReading | null {
  if (line.length > 80) return null;
  if (DUE_CUE_DETECT.test(line) || ASSESSMENT_CUE.test(line)) return null;
  const reading = readDate(line, weekStart);
  if (reading.spans.length === 0) return null;
  if (cleanText(cutSpans(line, reading.spans))) return null;
  return reading;
}

/**
 * OCR and pasted tables often put a title, a due date, and a category in
 * separate columns. The column order is not trustworthy, so those lines are
 * skipped and the page is flagged instead of guessed at.
 */
function looksLikeWideColumns(line: string): boolean {
  if (line.includes('\t')) return true;
  if (/\S {3,}\S/.test(line)) return true;
  return (line.match(/\|/g)?.length ?? 0) >= 2;
}

function hashId(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `wpi-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function dedupeKey(kind: WeeklyPlanItemKind, title: string, date: string | null, time: string | null, endTime: string | null, location: string): string {
  return [kind, title.toLowerCase().replace(/\s+/g, ' ').trim(), date ?? '', time ?? '', endTime ?? '', location.toLowerCase()]
    .join('|');
}

interface Candidates {
  items: WeeklyPlanDraftItem[];
  warnings: string[];
}

function createCollector(weekStart: Date) {
  const items: WeeklyPlanDraftItem[] = [];
  const globalWarnings: string[] = [];
  const seen = new Map<string, WeeklyPlanDraftItem>();
  const usedIds = new Set<string>();
  const weekEnd = isoDate(addDays(weekStart, 6));
  const weekStartIso = isoDate(weekStart);

  const add = (
    kind: WeeklyPlanItemKind,
    title: string,
    date: string | null,
    time: string | null,
    endTime: string | null,
    location: string,
    source: WeeklyPlanSource,
    warnings: string[],
    outside: boolean
  ): void => {
    if (!title) return;
    const itemWarnings = [...warnings];
    if (date && outside) {
      itemWarnings.push(
        `The date ${date} is outside the selected week (${weekStartIso} to ${weekEnd}). Check it before publishing.`
      );
    }
    if (!date && kind !== 'topic') {
      itemWarnings.push(
        kind === 'assignment'
          ? 'No due date was found for this assignment. Add one before publishing.'
          : kind === 'assessment'
            ? 'No date was found for this assessment. Add one before publishing.'
            : 'No date was found for this extra-help session. Add one before publishing.'
      );
    }
    let safeTitle = title;
    if (safeTitle.length > WEEKLY_PLAN_LIMITS.maxTitleChars) {
      safeTitle = safeTitle.slice(0, WEEKLY_PLAN_LIMITS.maxTitleChars).trim();
      itemWarnings.push('The title was shortened to 120 characters. Check it.');
    }
    if (location.length > WEEKLY_PLAN_LIMITS.maxLocationChars) {
      location = location.slice(0, WEEKLY_PLAN_LIMITS.maxLocationChars).trim();
      itemWarnings.push('The location was shortened to 160 characters. Check it.');
    }
    let excerpt = source.excerpt;
    if (excerpt.length > WEEKLY_PLAN_LIMITS.maxExcerptChars) {
      excerpt = excerpt.slice(0, WEEKLY_PLAN_LIMITS.maxExcerptChars).trim();
      itemWarnings.push('The source excerpt was shortened; open the original page for the full line.');
    }

    const key = dedupeKey(kind, safeTitle, date, time, endTime, location);
    const previous = seen.get(key);
    if (previous) {
      const duplicateWarning = 'This row appeared more than once; only the first copy was kept.';
      if (!previous.warnings.includes(duplicateWarning)) {
        previous.warnings.push(duplicateWarning);
      }
      return;
    }

    const baseId = hashId(key);
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);

    const item: WeeklyPlanDraftItem = {
      id,
      kind,
      title: safeTitle,
      date,
      time,
      endTime,
      location,
      source: { label: source.label, excerpt },
      warnings: itemWarnings,
      included: true
    };
    seen.set(key, item);
    items.push(item);
  };

  return { items, globalWarnings, add };
}

export function extractWeeklyPlan(pages: readonly WeeklyPlanPage[], weekStart: string): WeeklyPlanExtraction {
  const weekStartDate = parseWeekStart(weekStart);
  if (!weekStartDate) {
    return {
      items: [],
      warnings: ['Choose a valid Monday (YYYY-MM-DD) for the week start. Nothing was extracted.']
    };
  }

  const list = Array.isArray(pages) ? pages : [];
  const nonEmpty = list.some((page) => typeof page?.text === 'string' && normalizeText(page.text).length > 0);
  if (!nonEmpty) {
    return { items: [], warnings: ['No plan text was found. Nothing was added.'] };
  }

  const collector = createCollector(weekStartDate);
  if (list.length > WEEKLY_PLAN_LIMITS.maxPages) {
    collector.globalWarnings.push(
      `Only the first ${WEEKLY_PLAN_LIMITS.maxPages} pages were read. Split the selection and import again for the rest.`
    );
  }

  let totalChars = 0;
  let totalLimitWarned = false;

  for (let pageIndex = 0; pageIndex < Math.min(list.length, WEEKLY_PLAN_LIMITS.maxPages); pageIndex += 1) {
    const page = list[pageIndex];
    if (!page || typeof page.text !== 'string') continue;
    const fallbackLabel = `Page ${pageIndex + 1}`;
    const rawLabel = cleanText(typeof page.label === 'string' ? page.label : '');
    const label = rawLabel.slice(0, WEEKLY_PLAN_LIMITS.maxLabelChars) || fallbackLabel;
    if (rawLabel.length > WEEKLY_PLAN_LIMITS.maxLabelChars) {
      collector.globalWarnings.push('A page label was shortened to 120 characters.');
    }

    let text = normalizeText(page.text);
    if (text.length > WEEKLY_PLAN_LIMITS.maxPageChars) {
      text = truncateAtLineEnd(text, WEEKLY_PLAN_LIMITS.maxPageChars);
      collector.globalWarnings.push(
        `Page "${label}" was longer than ${WEEKLY_PLAN_LIMITS.maxPageChars.toLocaleString('en-US')} characters, so the end was not read.`
      );
    }
    const remaining = WEEKLY_PLAN_LIMITS.maxTotalChars - totalChars;
    if (text.length > remaining) {
      text = truncateAtLineEnd(text, remaining);
      if (!totalLimitWarned) {
        collector.globalWarnings.push(
          `The selected pages were longer than ${WEEKLY_PLAN_LIMITS.maxTotalChars.toLocaleString('en-US')} characters in total, so later text was not read.`
        );
        totalLimitWarned = true;
      }
    }
    totalChars += text.length;
    if (!text) continue;

    let previousTitle: { raw: string; title: string } | null = null;
    let currentDate: string | null = null;
    let inTopics = false;
    let columnsWarned = false;

    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim();
      if (!line) {
        previousTitle = null;
        currentDate = null;
        inTopics = false;
        continue;
      }

      if (looksLikeWideColumns(line)) {
        if (!columnsWarned) {
          collector.globalWarnings.push(
            `Page "${label}" looks like a multi-column layout. Rows with wide gaps were not parsed; add them manually.`
          );
          columnsWarned = true;
        }
        previousTitle = null;
        currentDate = null;
        inTopics = false;
        continue;
      }

      if (NEGATED_WORK.test(line) || NONE_LABEL.test(line) || NOTHING_DUE.test(line)) {
        previousTitle = null;
        inTopics = false;
        continue;
      }

      if (CANCELED_LINE.test(line)) {
        const cancellationWarning = `Page "${label}" mentions a cancellation; that row was not added. Check the original page.`;
        if (!collector.globalWarnings.includes(cancellationWarning)) {
          collector.globalWarnings.push(cancellationWarning);
        }
        previousTitle = null;
        inTopics = false;
        continue;
      }

      const dayHeading = readDayHeading(line, weekStartDate);

      if (inTopics) {
        if (TOPIC_SECTION.test(line)) {
          previousTitle = null;
          continue;
        }
        if (
          SECTION_HEADING.test(line) ||
          TOPIC_INLINE.test(line) ||
          dayHeading ||
          DUE_CUE_DETECT.test(line) ||
          EXTRA_HELP_CUE.test(line) ||
          ASSESSMENT_CUE.test(line)
        ) {
          inTopics = false;
        } else {
          const title = cleanText(line.replace(BULLET_PREFIX, ''));
          if (title) {
            collector.add(
              'topic',
              title,
              null,
              null,
              null,
              '',
              { label, excerpt: cleanExcerpt(line) },
              [],
              false
            );
          }
          previousTitle = null;
          continue;
        }
      }

      if (TOPIC_SECTION.test(line)) {
        inTopics = true;
        previousTitle = null;
        continue;
      }

      const inlineTopic = TOPIC_INLINE.exec(line);
      if (inlineTopic) {
        const title = cleanText(inlineTopic[1]);
        previousTitle = null;
        if (!title) continue;
        collector.add(
          'topic',
          title,
          null,
          null,
          null,
          '',
          { label, excerpt: cleanExcerpt(line) },
          [],
          false
        );
        continue;
      }

      if (dayHeading) {
        currentDate = dayHeading.date;
        previousTitle = null;
        if (dayHeading.warning) {
          collector.globalWarnings.push(`Page "${label}": ${dayHeading.warning}`);
        }
        continue;
      }

      if (EXTRA_HELP_CUE.test(line)) {
        const reading = readDate(line, weekStartDate);
        const withoutDate = cutSpans(line, reading.spans);
        const time = readTime(withoutDate);
        const withoutTime = cutSpans(withoutDate, time.span ? [time.span] : []);
        const location = readLocation(withoutTime);
        const title =
          cleanTitle(cutSpans(withoutTime, location.span ? [location.span] : [])) || 'Extra help';
        previousTitle = null;
        const warnings: string[] = [];
        if (reading.warning) warnings.push(reading.warning);
        if (time.warning) warnings.push(time.warning);
        if (!location.location) {
          warnings.push('No location was found for this extra-help session. Add one before publishing.');
        }
        const date = reading.spans.length === 0 ? currentDate : reading.date;
        collector.add(
          'extra-help',
          title,
          date,
          time.time,
          time.endTime,
          location.location,
          { label, excerpt: cleanExcerpt(line) },
          warnings,
          date ? isOutsideWeek(date, weekStartDate) : false
        );
        continue;
      }

      if (DUE_CUE_DETECT.test(line)) {
        const reading = readDate(line, weekStartDate);
        let title = cleanTitle(cutSpans(line, reading.spans));
        let excerpt = cleanExcerpt(line);
        if (!title && previousTitle) {
          title = previousTitle.title;
          excerpt = `${previousTitle.raw}\n${cleanExcerpt(line)}`;
        }
        previousTitle = null;
        if (!title) {
          collector.globalWarnings.push(
            `Page "${label}" has a due date without a readable task title. That row was not added.`
          );
          continue;
        }
        const warnings = reading.warning ? [reading.warning] : [];
        collector.add(
          'assignment',
          title,
          reading.date,
          null,
          null,
          '',
          { label, excerpt },
          warnings,
          reading.outside
        );
        continue;
      }

      if (REVIEW_OF_ASSESSMENT.test(line) || ASSESSMENT_REVIEW_SUFFIX.test(line)) {
        previousTitle = null;
        continue;
      }

      if (ASSESSMENT_CUE.test(line) && !ASSESSMENT_IS_VERB.test(line)) {
        const reading = readDate(line, weekStartDate);
        const title = cleanTitle(cutSpans(line, reading.spans));
        previousTitle = null;
        if (!title) {
          collector.globalWarnings.push(
            `Page "${label}" has an assessment line without a readable title. That row was not added.`
          );
          continue;
        }
        const date = reading.spans.length === 0 ? currentDate : reading.date;
        const warnings = reading.warning ? [reading.warning] : [];
        collector.add(
          'assessment',
          title,
          date,
          null,
          null,
          '',
          { label, excerpt: cleanExcerpt(line) },
          warnings,
          date ? isOutsideWeek(date, weekStartDate) : false
        );
        continue;
      }

      const plainReading = readDate(line, weekStartDate);
      const plainTitle = cleanTitle(line);
      const eligible =
        plainReading.spans.length === 0 &&
        plainTitle.length >= 3 &&
        plainTitle.length <= 160 &&
        /[A-Za-z]/.test(plainTitle) &&
        !/:$/.test(line);
      previousTitle = eligible ? { raw: cleanExcerpt(line), title: plainTitle } : null;
    }
  }

  let items = collector.items;
  if (items.length > WEEKLY_PLAN_LIMITS.maxItems) {
    items = items.slice(0, WEEKLY_PLAN_LIMITS.maxItems);
    collector.globalWarnings.push(
      `Only the first ${WEEKLY_PLAN_LIMITS.maxItems} possible items are shown. Split the pages and import again to review the rest.`
    );
  }

  if (items.length === 0) {
    collector.globalWarnings.push(
      'No due assignments, assessments, extra help or topics were found. Check the page text.'
    );
  }

  return { items, warnings: collector.globalWarnings };
}
