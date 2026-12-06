import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  ArrowRight,
  BookOpen,
  CalendarRange,
  CheckCircle2,
  FileText,
  FileUp,
  Info,
  ListChecks,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
  X
} from 'lucide-react';
import { api } from './api';
import type { Viewer } from './api';
import { extractWeeklyPlan } from './weekly-plan-extract';
import { extractFiles } from '../import/index';

/* -------------------------------------------------------------------------- */
/* Contract-shaped local types                                                */
/* -------------------------------------------------------------------------- */

type Kind = 'assignment' | 'assessment' | 'extra-help' | 'topic';

interface SourceRef {
  label: string;
  excerpt: string;
}

interface DraftItem {
  id: string;
  kind: Kind;
  title: string;
  date: string | null;
  time: string | null;
  endTime: string | null;
  location: string;
  source: SourceRef;
  warnings: string[];
  included: boolean;
}

interface PublishedItem {
  id: string;
  kind: Kind;
  title: string;
  date: string | null;
  time: string | null;
  endTime: string | null;
  location: string;
  source?: SourceRef;
  assignmentId?: string;
  extraHelpId?: string;
}

interface Plan {
  classId: string;
  classTitle: string;
  weekStart: string;
  version: number;
  publishedAt: string;
  items: PublishedItem[];
}

interface PlanSummary {
  classId: string;
  classTitle: string;
  weekStart: string;
  version: number;
  publishedAt: string;
  itemCount: number;
}

interface PayloadItem {
  id: string;
  kind: Kind;
  title: string;
  date: string | null;
  time: string | null;
  endTime: string | null;
  location: string;
  source: SourceRef;
}

interface Classroom {
  id: string;
  title: string;
  archived?: boolean;
}

interface SourcePage {
  label: string;
  text: string;
}

interface Progress {
  file: string;
  stage: string;
  fraction: number;
}

interface Review {
  signature: string;
  baseVersion: number;
  classId: string;
  classTitle: string;
  weekStart: string;
  items: PayloadItem[];
  warnings: string[];
}

interface DiffEntry {
  status: 'added' | 'changed' | 'unchanged';
  item: DraftItem;
  previous?: PublishedItem;
  changes: string[];
}

interface ManualForm {
  kind: Kind;
  title: string;
  date: string;
  time: string;
  endTime: string;
  location: string;
}

const EMPTY_MANUAL: ManualForm = {
  kind: 'assignment',
  title: '',
  date: '',
  time: '',
  endTime: '',
  location: ''
};

const KIND_LABELS: Record<Kind, string> = {
  assignment: 'Assignment',
  assessment: 'Assessment',
  'extra-help': 'Extra help',
  topic: 'Topic'
};

const KIND_ORDER: Kind[] = ['assignment', 'assessment', 'extra-help', 'topic'];

const STUDENT_SECTIONS: Array<{ kind: Kind; title: string; copy: string }> = [
  {
    kind: 'assignment',
    title: 'Due from this plan',
    copy: 'Deadlines that became class assignments in Assignments.'
  },
  {
    kind: 'assessment',
    title: 'Announced assessments',
    copy: 'Tests and quizzes your teacher announced. They are not invented homework.'
  },
  {
    kind: 'extra-help',
    title: 'Extra help',
    copy: 'Sessions published through Extra help.'
  },
  {
    kind: 'topic',
    title: 'Lesson topics',
    copy: 'What the class is covering this week.'
  }
];

const ALLOWED_EXTENSIONS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'txt', 'md', 'markdown']);

/* -------------------------------------------------------------------------- */
/* Date, text and payload helpers                                             */
/* -------------------------------------------------------------------------- */

function clip(value: unknown, max: number): string {
  return String(value ?? '').slice(0, max);
}

function unique(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function isKind(value: unknown): value is Kind {
  return value === 'assignment' || value === 'assessment' || value === 'extra-help' || value === 'topic';
}

function parseIsoDate(value: string | null | undefined): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day, 12));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) return null;
  return parsed;
}

function isMonday(value: string): boolean {
  const parsed = parseIsoDate(value);
  return Boolean(parsed && parsed.getUTCDay() === 1);
}

function isoFromLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function mondayOf(date = new Date()): string {
  const local = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = local.getDay();
  local.setDate(local.getDate() - (day === 0 ? 6 : day - 1));
  return isoFromLocalDate(local);
}

function addDays(value: string, days: number): string {
  const parsed = parseIsoDate(value);
  if (!parsed) return value;
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

function dateLabel(value: string | null): string {
  const parsed = parseIsoDate(value);
  if (!parsed) return 'No date';
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC'
  }).format(parsed);
}

function weekRangeLong(value: string): string {
  const start = parseIsoDate(value);
  if (!start) return 'Choose a Monday to set the week.';
  const end = parseIsoDate(addDays(value, 4));
  if (!end) return value;
  const startText = new Intl.DateTimeFormat('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC'
  }).format(start);
  const endText = new Intl.DateTimeFormat('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC'
  }).format(end);
  return `${startText} – ${endText}`;
}

function weekRangeShort(value: string): string {
  const start = parseIsoDate(value);
  const end = parseIsoDate(addDays(value, 4));
  if (!start || !end) return value;
  const month = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });
  return `${month.format(start)} ${start.getUTCDate()}–${end.getUTCDate()}`;
}

function timeRange(start: string | null, end: string | null): string {
  if (start && end) return `${start}–${end}`;
  if (start) return `Starts ${start}`;
  if (end) return `Ends ${end}`;
  return '';
}

function publishedLabel(value: string): string {
  if (!value) return '';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
}

function normalizeTime(value: unknown): string | null {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : null;
}

function hashText(value: string): string {
  let hash = 5381;
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) + hash) ^ value.charCodeAt(index);
  }
  return (hash >>> 0).toString(36);
}

function fallbackId(item: { kind: string; title: string; date: string | null }): string {
  return `auto-${item.kind}-${hashText(`${item.title}|${item.date ?? ''}`)}`;
}

function isPrivateNotebookLink(value: string): boolean {
  return value.split('\n').some((line) => {
    const trimmed = line.trim();
    return /^onenote:/i.test(trimmed) ||
      /^https?:\/\/\S*(onenote\.(com|office\.com)|sharepoint\.com|1drv\.ms|onedrive\.live\.com)\S*$/i.test(trimmed);
  });
}

function fileExtension(name: string): string {
  const match = /\.([^.\\/]+)$/.exec(name);
  return match ? match[1].toLowerCase() : '';
}

function fileProblem(file: File): string | null {
  const extension = fileExtension(file.name);
  if (extension === 'one' || extension === 'onetoc2') {
    return `${file.name}: Native OneNote .one files cannot be read here. Export only the selected weekly page as a PDF or screenshot, or paste its text. No Microsoft sign-in or notebook sync is used.`;
  }
  if (extension === 'docx' || extension === 'pptx' || extension === 'doc' || extension === 'ppt') {
    return `${file.name}: This weekly-plan importer accepts PDF, PNG/JPG images or plain text. Export the selected page as PDF first.`;
  }
  if (!ALLOWED_EXTENSIONS.has(extension)) {
    return `${file.name}: unsupported file type. Add a PDF, PNG/JPG image or plain-text page.`;
  }
  return null;
}

function normalizeDraft(raw: Partial<DraftItem> & { source?: Partial<SourceRef> }, index: number): DraftItem {
  const warnings = Array.isArray(raw.warnings) ? raw.warnings.filter((entry): entry is string => typeof entry === 'string') : [];
  const rawDate = typeof raw.date === 'string' && raw.date ? raw.date : null;
  const date = rawDate && parseIsoDate(rawDate) ? rawDate : null;
  if (rawDate && !date) warnings.push('Date could not be read; add a date.');
  const rawTime = typeof raw.time === 'string' && raw.time ? raw.time : null;
  const time = normalizeTime(rawTime);
  if (rawTime && !time) warnings.push('Start time could not be read; add a time.');
  const rawEnd = typeof raw.endTime === 'string' && raw.endTime ? raw.endTime : null;
  const endTime = normalizeTime(rawEnd);
  if (rawEnd && !endTime) warnings.push('End time could not be read; add a time.');
  const kind = isKind(raw.kind) ? raw.kind : 'topic';
  const title = clip(raw.title, 120).trim();
  const item = {
    id: clip(raw.id, 80) || fallbackId({ kind, title, date }),
    kind,
    title,
    date,
    time,
    endTime,
    location: clip(raw.location, 160),
    source: {
      label: clip(raw.source?.label || 'Imported page', 120),
      excerpt: clip(raw.source?.excerpt, 1000)
    },
    warnings: unique(warnings),
    included: raw.included !== false
  };
  return item;
}

function normalizePublished(raw: PublishedItem, index: number): PublishedItem {
  const date = typeof raw.date === 'string' && parseIsoDate(raw.date) ? raw.date : null;
  return {
    id: clip(raw.id, 80) || `published-${index}`,
    kind: isKind(raw.kind) ? raw.kind : 'topic',
    title: clip(raw.title, 120),
    date,
    time: normalizeTime(raw.time),
    endTime: normalizeTime(raw.endTime),
    location: clip(raw.location, 160),
    ...(raw.source && typeof raw.source === 'object'
      ? { source: { label: clip(raw.source.label, 120), excerpt: clip(raw.source.excerpt, 1000) } }
      : {}),
    ...(typeof raw.assignmentId === 'string' ? { assignmentId: clip(raw.assignmentId, 80) } : {}),
    ...(typeof raw.extraHelpId === 'string' ? { extraHelpId: clip(raw.extraHelpId, 80) } : {})
  };
}

function normalizePlan(raw: Plan): Plan {
  return {
    classId: clip(raw.classId, 80),
    classTitle: clip(raw.classTitle, 120),
    weekStart: clip(raw.weekStart, 10),
    version: Number.isFinite(raw.version) ? raw.version : 0,
    publishedAt: typeof raw.publishedAt === 'string' ? raw.publishedAt : '',
    items: Array.isArray(raw.items) ? raw.items.slice(0, 50).map(normalizePublished) : []
  };
}

function buildPayload(items: DraftItem[]): PayloadItem[] {
  return items.filter((item) => item.included).map((item) => ({
    id: clip(item.id, 80),
    kind: item.kind,
    title: clip(item.title.trim(), 120),
    date: item.date,
    time: item.time,
    endTime: item.endTime,
    location: clip(item.location.trim(), 160),
    source: {
      label: clip(item.source.label.trim() || 'Manual entry', 120),
      excerpt: clip(item.source.excerpt, 1000)
    }
  }));
}

function signatureOf(classId: string, weekStart: string, items: PayloadItem[]): string {
  return JSON.stringify({ classId, weekStart, items });
}

function itemProblems(item: DraftItem): string[] {
  if (!item.included) return [];
  const problems: string[] = [];
  if (!item.title.trim()) problems.push('A title is required.');
  if (!item.date && (item.time || item.endTime)) {
    problems.push('A date is required when a start or end time is entered.');
  }
  if (item.endTime && !item.time) problems.push('Add a start time or clear the end time.');
  if (item.time && item.endTime && item.endTime <= item.time) problems.push('The end time must be after the start time.');
  if (item.kind === 'assignment' || item.kind === 'assessment') {
    if (!item.date) problems.push('Date is required for a deadline or announced assessment.');
  }
  if (item.kind === 'extra-help') {
    if (!item.date) problems.push('Date is required for an extra-help session.');
    if (!item.time) problems.push('Start time is required for an extra-help session.');
    if (!item.endTime) problems.push('End time is required for an extra-help session.');
    if (!item.location.trim()) problems.push('Location is required for an extra-help session.');
    if (item.time && item.endTime && item.endTime <= item.time) problems.push('The end time must be after the start time.');
  }
  return problems;
}

function reconciliationWarnings(items: DraftItem[], plan: Plan | null): { items: DraftItem[]; warnings: string[] } {
  if (!plan || plan.items.length === 0) return { items, warnings: [] };
  const used = new Set<string>();
  const warnings: string[] = [];
  const normalizedTitle = (value: string) => value.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  const next = items.map((item) => {
    if (plan.items.some((previous) => previous.id === item.id)) {
      used.add(item.id);
      return item;
    }
    const sameTitle = plan.items.filter((previous) =>
      !used.has(previous.id) &&
      previous.kind === item.kind &&
      normalizedTitle(previous.title) === normalizedTitle(item.title)
    );
    const exact = sameTitle.filter((previous) => previous.date === item.date);
    if (exact.length === 1) {
      used.add(exact[0].id);
      return {
        ...item,
        id: exact[0].id,
        warnings: unique([
          ...item.warnings,
          `Matched to the existing “${exact[0].title}” item by title, type and date. Its ID was reused so the linked record can be updated.`
        ])
      };
    }
    if (exact.length > 1) {
      warnings.push(
        `“${item.title}” matches more than one published item by title, type and date. It keeps a new ID; verify whether it is a new item or an edit before publishing.`
      );
      return item;
    }
    if (sameTitle.length > 0) {
      warnings.push(
        `“${item.title}” has the same title and type as a published item but a different date. It keeps a new ID; verify whether it is an edit or a separate item before publishing.`
      );
      return item;
    }
    return item;
  });
  return { items: next, warnings };
}

function diffAgainstPlan(included: DraftItem[], plan: Plan | null): { entries: DiffEntry[]; leftOut: PublishedItem[] } {
  const fields: Array<{ key: keyof Pick<DraftItem, 'kind' | 'title' | 'date' | 'time' | 'endTime' | 'location'>; label: string }> = [
    { key: 'kind', label: 'type' },
    { key: 'title', label: 'title' },
    { key: 'date', label: 'date' },
    { key: 'time', label: 'start time' },
    { key: 'endTime', label: 'end time' },
    { key: 'location', label: 'location' }
  ];
  const entries = included.map((item): DiffEntry => {
    const previous = plan?.items.find((entry) => entry.id === item.id);
    if (!previous) return { status: 'added', item, changes: [] };
    const changes = fields
      .filter(({ key }) => String(item[key] ?? '').trim() !== String(previous[key] ?? '').trim())
      .map(({ label }) => label);
    return {
      status: changes.length ? 'changed' : 'unchanged',
      item,
      previous,
      changes
    };
  });
  const includedIds = new Set(included.map((item) => item.id));
  const leftOut = (plan?.items ?? []).filter((item) => !includedIds.has(item.id));
  return { entries, leftOut };
}

/* -------------------------------------------------------------------------- */
/* Small presentational pieces                                                */
/* -------------------------------------------------------------------------- */

function KindBadge({ kind }: { kind: Kind }) {
  return <span className={`weekly-plan-kind is-${kind}`}>{KIND_LABELS[kind]}</span>;
}

function DraftCard({
  item,
  onChange,
  onRemove,
  onToggle
}: {
  item: DraftItem;
  onChange: (id: string, patch: Partial<DraftItem>) => void;
  onRemove: (id: string) => void;
  onToggle: (id: string, included: boolean) => void;
}) {
  const base = useId();
  const problems = itemProblems(item);
  return (
    <article
      className={`weekly-plan-item ${item.included ? '' : 'is-excluded'}`}
      aria-label={`Draft item: ${item.title.trim() || KIND_LABELS[item.kind]}`}
    >
      <div className="weekly-plan-item-head">
        <label className="community-check weekly-plan-include">
          <input
            type="checkbox"
            checked={item.included}
            onChange={(event) => onToggle(item.id, event.target.checked)}
          />
          <span>{item.included ? 'Included in this plan' : 'Excluded from this plan'}</span>
        </label>
        <KindBadge kind={item.kind} />
        <button
          type="button"
          className="quiet weekly-plan-remove"
          aria-label={`Remove draft item ${item.title.trim() || KIND_LABELS[item.kind]}`}
          onClick={() => onRemove(item.id)}
        >
          Remove
        </button>
      </div>

      <div className="weekly-plan-item-fields">
        <div>
          <label htmlFor={`${base}-kind`}>Type</label>
          <select
            id={`${base}-kind`}
            value={item.kind}
            onChange={(event) => onChange(item.id, { kind: event.target.value as Kind })}
          >
            {KIND_ORDER.map((kind) => (
              <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>
            ))}
          </select>
        </div>
        <div className="weekly-plan-field-wide">
          <label htmlFor={`${base}-title`}>Title</label>
          <input
            id={`${base}-title`}
            value={item.title}
            maxLength={120}
            onChange={(event) => onChange(item.id, { title: event.target.value })}
          />
        </div>
        <div>
          <label htmlFor={`${base}-date`}>
            Date {item.kind === 'topic' ? '(optional)' : '(required)'}
          </label>
          <input
            id={`${base}-date`}
            type="date"
            value={item.date ?? ''}
            onChange={(event) => onChange(item.id, { date: event.target.value || null })}
          />
        </div>
        <div>
          <label htmlFor={`${base}-time`}>
            Start time {item.kind === 'extra-help' ? '(required)' : '(optional)'}
          </label>
          <input
            id={`${base}-time`}
            type="time"
            value={item.time ?? ''}
            onChange={(event) => onChange(item.id, { time: event.target.value || null })}
          />
        </div>
        <div>
          <label htmlFor={`${base}-end`}>
            End time {item.kind === 'extra-help' ? '(required)' : '(optional)'}
          </label>
          <input
            id={`${base}-end`}
            type="time"
            value={item.endTime ?? ''}
            onChange={(event) => onChange(item.id, { endTime: event.target.value || null })}
          />
        </div>
        <div>
          <label htmlFor={`${base}-location`}>
            Location {item.kind === 'extra-help' ? '(required)' : '(optional)'}
          </label>
          <input
            id={`${base}-location`}
            value={item.location}
            maxLength={160}
            onChange={(event) => onChange(item.id, { location: event.target.value })}
          />
        </div>
      </div>

      {problems.length > 0 ? (
        <p className="weekly-plan-item-error">
          {problems.join(' ')}
        </p>
      ) : null}

      {item.warnings.length > 0 ? (
        <ul className="weekly-plan-warnings" aria-label="Item warnings">
          {item.warnings.map((warning, index) => (
            <li key={`${item.id}-warning-${index}`}><TriangleAlert size={14} /> {warning}</li>
          ))}
        </ul>
      ) : null}

      <blockquote className="weekly-plan-excerpt">
        <span>Source excerpt · {item.source.label}</span>
        {item.source.excerpt ? item.source.excerpt : 'No source excerpt for this manual item.'}
      </blockquote>
    </article>
  );
}

function PublishedRow({
  item,
  teach,
  onNavigate
}: {
  item: PublishedItem;
  teach: boolean;
  onNavigate?: (view: string) => void;
}) {
  return (
    <li className="weekly-plan-published-row">
      <div className="weekly-plan-published-main">
        <KindBadge kind={item.kind} />
        <div>
          <strong>{item.title || 'Untitled item'}</strong>
          <p className="community-muted">
            {item.date ? dateLabel(item.date) : 'No date'}
            {item.time || item.endTime ? ` · ${timeRange(item.time, item.endTime)}` : ''}
            {item.location ? ` · ${item.location}` : ''}
          </p>
        </div>
      </div>
      <div className="weekly-plan-published-links">
        {item.assignmentId ? (
          <span className="weekly-plan-linked">In Assignments</span>
        ) : null}
        {item.extraHelpId ? (
          <span className="weekly-plan-linked">In Extra help</span>
        ) : null}
        {teach && item.source ? (
          <details className="weekly-plan-source-details">
            <summary>Source excerpt</summary>
            <p>{item.source.excerpt || 'No excerpt was saved.'}</p>
            <small>{item.source.label}</small>
          </details>
        ) : null}
        {!teach && item.assignmentId && onNavigate ? (
          <button
            type="button"
            className="quiet"
            aria-label={`Open Assignments for ${item.title}`}
            onClick={() => onNavigate('homework')}
          >
            Assignments <ArrowRight size={14} />
          </button>
        ) : null}
        {!teach && item.extraHelpId && onNavigate ? (
          <button
            type="button"
            className="quiet"
            aria-label={`Open Extra help for ${item.title}`}
            onClick={() => onNavigate('extra-help')}
          >
            Extra help <ArrowRight size={14} />
          </button>
        ) : null}
      </div>
    </li>
  );
}

/* -------------------------------------------------------------------------- */
/* Panel                                                                      */
/* -------------------------------------------------------------------------- */

export function WeeklyPlanPanel({
  user,
  onNavigate
}: {
  user: Viewer;
  onNavigate?: (view: string) => void;
}) {
  const permitted = user.role === 'teacher' || user.role === 'student';
  const teach = user.role === 'teacher';
  const todayWeek = mondayOf();
  const identity = `${user.id}:${user.role}`;

  const [classes, setClasses] = useState<Classroom[]>([]);
  const [classesLoading, setClassesLoading] = useState(permitted);
  const [classesError, setClassesError] = useState('');
  const [classId, setClassId] = useState('');
  const [weekStart, setWeekStart] = useState(todayWeek);
  const [weekError, setWeekError] = useState('');

  const [plan, setPlan] = useState<Plan | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [planError, setPlanError] = useState('');
  const [summaries, setSummaries] = useState<PlanSummary[]>([]);
  const [summariesError, setSummariesError] = useState('');
  const [summariesTruncated, setSummariesTruncated] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [publishTick, setPublishTick] = useState(0);

  const [draft, setDraft] = useState<DraftItem[] | null>(null);
  const [pages, setPages] = useState<SourcePage[]>([]);
  const [pastedPages, setPastedPages] = useState<SourcePage[]>([]);
  const [pasteLabel, setPasteLabel] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [fileNames, setFileNames] = useState<string[]>([]);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [importError, setImportError] = useState('');
  const [parseWarnings, setParseWarnings] = useState<string[]>([]);
  const [importNotice, setImportNotice] = useState('');

  const [manual, setManual] = useState<ManualForm>({ ...EMPTY_MANUAL });
  const [manualError, setManualError] = useState('');
  const [formError, setFormError] = useState('');
  const [reviewNotice, setReviewNotice] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState('');
  const [publishWarnings, setPublishWarnings] = useState<string[]>([]);
  const [success, setSuccess] = useState('');

  const alive = useRef(true);
  const jobGeneration = useRef(0);
  const abortController = useRef<AbortController | null>(null);
  const classesGeneration = useRef(0);
  const planGeneration = useRef(0);
  const summaryGeneration = useRef(0);
  const lastContext = useRef('');
  const planRef = useRef<Plan | null>(null);
  const manualCounter = useRef(0);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      jobGeneration.current += 1;
      abortController.current?.abort();
      abortController.current = null;
    };
  }, []);

  useEffect(() => {
    planRef.current = plan;
  }, [plan]);

  const contextKey = permitted ? `${identity}:${classId}:${weekStart}` : '';
  lastContext.current ||= contextKey;
  const validWeek = isMonday(weekStart);

  // A class/week/account switch is a privacy boundary. It aborts any local
  // extraction and drops unpublished pages, draft edits and confirmation.
  useEffect(() => {
    if (lastContext.current === contextKey) return;
    lastContext.current = contextKey;
    jobGeneration.current += 1;
    abortController.current?.abort();
    abortController.current = null;
    setExtracting(false);
    setProgress(null);
    setDraft(null);
    setPages([]);
    setPastedPages([]);
    setPasteLabel('');
    setPasteText('');
    setFileNames([]);
    setSelectedFiles([]);
    setImportError('');
    setParseWarnings([]);
    setImportNotice('');
    setManual({ ...EMPTY_MANUAL });
    setManualError('');
    setFormError('');
    setReviewNotice('');
    setReview(null);
    setConfirmed(false);
    setPublishError('');
    setPublishWarnings([]);
    setSuccess('');
    setPlan(null);
    setPlanError('');
  }, [contextKey]);

  /* ---------------------------- class loading ---------------------------- */

  useEffect(() => {
    if (!permitted) return;
    const generation = ++classesGeneration.current;
    let live = true;
    setClassesLoading(true);
    setClassesError('');
    api<{ items: Classroom[] }>('/classes')
      .then((response) => {
        if (!live || generation !== classesGeneration.current) return;
        const list = (Array.isArray(response.items) ? response.items : [])
          .filter((entry) => entry && typeof entry.id === 'string' && typeof entry.title === 'string')
          .filter((entry) => entry.archived !== true);
        setClasses(list);
        setClassId((current) => {
          if (current && list.some((entry) => entry.id === current)) return current;
          return user.role === 'student' ? list[0]?.id ?? '' : '';
        });
      })
      .catch((error) => {
        if (!live || generation !== classesGeneration.current) return;
        setClasses([]);
        setClassId('');
        setClassesError(messageOf(error, 'Your classes could not be loaded.'));
      })
      .finally(() => {
        if (live && generation === classesGeneration.current) setClassesLoading(false);
      });
    return () => { live = false; };
  }, [attempt, permitted, user.id, user.role]);

  useEffect(() => {
    if (!permitted) return;
    const generation = ++summaryGeneration.current;
    let live = true;
    setSummariesError('');
    api<{ items: PlanSummary[]; truncated?: boolean; limit?: number }>('/weekly-plans')
      .then((response) => {
        if (!live || generation !== summaryGeneration.current) return;
        setSummaries(Array.isArray(response.items) ? response.items : []);
        setSummariesTruncated(response.truncated === true);
      })
      .catch((error) => {
        if (!live || generation !== summaryGeneration.current) return;
        setSummaries([]);
        setSummariesTruncated(false);
        setSummariesError(messageOf(error, 'Published weeks could not be listed.'));
      });
    return () => { live = false; };
  }, [attempt, permitted, publishTick, user.id]);

  /* ----------------------------- plan loading ---------------------------- */

  useEffect(() => {
    if (!permitted || !classId || !validWeek) {
      setPlan(null);
      setPlanLoading(false);
      return;
    }
    const generation = ++planGeneration.current;
    let live = true;
    setPlanLoading(true);
    setPlanError('');
    api<{ item: Plan | null }>(`/classes/${classId}/weekly-plans/${weekStart}`)
      .then((response) => {
        if (!live || generation !== planGeneration.current) return;
        setPlan(response.item ? normalizePlan(response.item) : null);
      })
      .catch((error) => {
        if (!live || generation !== planGeneration.current) return;
        setPlan(null);
        setPlanError(messageOf(error, 'This weekly plan could not be loaded.'));
      })
      .finally(() => {
        if (live && generation === planGeneration.current) setPlanLoading(false);
      });
    return () => { live = false; };
  }, [attempt, classId, permitted, user.id, validWeek, weekStart]);

  /* ---------------------------- local helpers ---------------------------- */

  const activeClass = classes.find((entry) => entry.id === classId);
  const classTitle = activeClass?.title || plan?.classTitle || '';
  const classSummaries = summaries
    .filter((summary) => summary.classId === classId)
    .slice()
    .sort((left, right) => right.weekStart.localeCompare(left.weekStart));
  const included = (draft ?? []).filter((item) => item.included);

  function markChanged() {
    setSuccess('');
    setFormError('');
    if (review) {
      setReviewNotice('Plan changed. Review the updated draft again before publishing.');
      setReview(null);
      setConfirmed(false);
    }
  }

  function applyOutcome(sourcePages: SourcePage[], outcome: { items: unknown[]; warnings?: string[] }, extraWarnings: string[]) {
    let normalized = (Array.isArray(outcome.items) ? outcome.items : [])
      .slice(0, 50)
      .map((raw, index) => normalizeDraft(raw as Partial<DraftItem>, index));
    const warnings = [...extraWarnings, ...(Array.isArray(outcome.warnings) ? outcome.warnings : [])];
    if ((outcome.items?.length ?? 0) > 50) {
      warnings.push('Only the first 50 extracted items are kept. Split the plan into more specific pages.');
    }
    const reconciled = reconciliationWarnings(normalized, planRef.current);
    normalized = reconciled.items;
    warnings.push(...reconciled.warnings);
    setDraft(normalized);
    setPages(sourcePages);
    setParseWarnings(unique(warnings));
    setImportError('');
    setReview(null);
    setConfirmed(false);
    setSuccess('');
    setFormError('');
    setImportNotice(
      normalized.length > 0
        ? `Found ${normalized.length} draft ${normalized.length === 1 ? 'item' : 'items'} in ${sourcePages.length} ${sourcePages.length === 1 ? 'page' : 'pages'}. Check every date, include only what belongs in this week, then review.`
        : 'No weekly-plan items were found. Your source is still here. Try a clearer page, choose the correct week, or add items manually below.'
    );
  }

  async function runFiles(files: File[]) {
    if (!files.length || extracting) return;
    const problems = files.map(fileProblem).filter((problem): problem is string => Boolean(problem));
    if (problems.length > 0) {
      setImportError(problems.join(' '));
      return;
    }
    if (!classId || !validWeek) {
      setImportError('Choose a class and a Monday week before importing a page.');
      return;
    }

    jobGeneration.current += 1;
    const generation = jobGeneration.current;
    abortController.current?.abort();
    const controller = new AbortController();
    abortController.current = controller;
    setFileNames(files.map((file) => file.name));
    setSelectedFiles(files);
    setExtracting(true);
    setProgress({ file: files[0].name, stage: 'Starting', fraction: 0 });
    setImportError('');
    setParseWarnings([]);
    setImportNotice('');
    setReview(null);
    setConfirmed(false);
    setSuccess('');

    try {
      const extracted = await extractFiles(files, (next) => {
        if (generation === jobGeneration.current) setProgress(next);
      }, controller.signal);
      if (generation !== jobGeneration.current || !alive.current) return;
      const sourcePages = extracted.flatMap((file) =>
        file.pages.map((page) => ({
          label: clip(`${file.name} — ${page.label}`, 120),
          text: page.text
        }))
      );
      const extractionWarnings = extracted.flatMap((file) => file.warnings);
      setPages(sourcePages);
      setPastedPages([]);
      if (sourcePages.length === 0) {
        throw new Error('The file was read, but no page text was found. Your source is still local; try a clearer page.');
      }
      applyOutcome(sourcePages, extractWeeklyPlan(sourcePages, weekStart), extractionWarnings);
    } catch (error) {
      if (generation !== jobGeneration.current || !alive.current) return;
      const code = (error as { code?: string }).code;
      if (code === 'cancelled' || controller.signal.aborted) {
        setImportNotice('Extraction cancelled. Your selected page names are kept; nothing was published.');
      } else {
        setImportError(messageOf(error, 'The page could not be read. Your local source is preserved.'));
      }
    } finally {
      if (generation === jobGeneration.current && alive.current) {
        setExtracting(false);
        setProgress(null);
      }
    }
  }

  function cancelExtraction() {
    jobGeneration.current += 1;
    abortController.current?.abort();
    abortController.current = null;
    setExtracting(false);
    setProgress(null);
    setImportNotice('Extraction cancelled. Your selected page names are kept; nothing was published.');
  }

  function addPastedPage() {
    const text = pasteText.trim();
    if (!text) {
      setImportError('Paste the weekly page text first.');
      return;
    }
    if (isPrivateNotebookLink(text)) {
      setImportError('Private OneNote links cannot be read here. Export the selected weekly page as a PDF or screenshot, or paste its visible text. No Microsoft sign-in or notebook sync is used.');
      return;
    }
    if (text.length > 2_000_000) {
      setImportError('That pasted page is too long. Paste only the selected weekly page, not an entire notebook.');
      return;
    }
    const label = pasteLabel.trim().slice(0, 120) || `Pasted page ${pastedPages.length + 1}`;
    setPastedPages((current) => [...current, { label, text }]);
    setPasteLabel('');
    setPasteText('');
    setImportError('');
    setImportNotice('Pasted page added locally. Add another page or extract this draft.');
  }

  function extractPastedPages() {
    if (pastedPages.length === 0) {
      setImportError('Add at least one pasted page before extracting.');
      return;
    }
    const total = pastedPages.reduce((sum, page) => sum + page.text.length, 0);
    if (total > 2_000_000) {
      setImportError('These pasted pages are too long. Keep only the selected weekly pages.');
      return;
    }
    if (!classId || !validWeek) {
      setImportError('Choose a class and a Monday week before extracting.');
      return;
    }
    jobGeneration.current += 1;
    abortController.current?.abort();
    abortController.current = null;
    setExtracting(false);
    setProgress(null);
    setFileNames([]);
    setReview(null);
    setConfirmed(false);
    setSuccess('');
    try {
      setPages(pastedPages);
      applyOutcome(pastedPages, extractWeeklyPlan(pastedPages, weekStart), []);
    } catch (error) {
      setImportError(messageOf(error, 'The local extractor could not read this text. Your pasted pages are still here.'));
    }
  }

  function updateDraft(id: string, patch: Partial<DraftItem>) {
    setDraft((current) => current ? current.map((item) => {
      if (item.id !== id) return item;
      // Source warnings about a missing field should not linger after the
      // teacher supplies that field. Keep unrelated warnings, including
      // outside-week and ambiguous-match notes.
      let warnings = item.warnings;
      if (patch.date !== undefined) {
        warnings = warnings.filter((warning) => !/(due date|date was not|date could not|no date)/i.test(warning));
      }
      if (patch.time !== undefined || patch.endTime !== undefined) {
        warnings = warnings.filter((warning) => !/time/i.test(warning));
      }
      if (patch.location !== undefined) {
        warnings = warnings.filter((warning) => !/location/i.test(warning));
      }
      return { ...item, ...patch, warnings };
    }) : current);
    markChanged();
  }

  function toggleDraft(id: string, isIncluded: boolean) {
    updateDraft(id, { included: isIncluded });
  }

  function removeDraft(id: string) {
    setDraft((current) => current ? current.filter((item) => item.id !== id) : current);
    markChanged();
  }

  function addManualItem(event?: FormEvent) {
    event?.preventDefault();
    if (!manual.title.trim()) {
      setManualError('Add a title for the manual item.');
      return;
    }
    if ((draft?.length ?? 0) >= 50) {
      setManualError('This plan already has 50 items. Remove one before adding another.');
      return;
    }
    const date = manual.date && parseIsoDate(manual.date) ? manual.date : null;
    const time = manual.time ? normalizeTime(manual.time) : null;
    const endTime = manual.endTime ? normalizeTime(manual.endTime) : null;
    const id = `manual-${hashText(`${manual.kind}|${manual.title.trim()}|${date ?? ''}`)}-${manualCounter.current++}`;
    const item: DraftItem = {
      id: clip(id, 80),
      kind: manual.kind,
      title: clip(manual.title.trim(), 120),
      date,
      time,
      endTime,
      location: clip(manual.location.trim(), 160),
      source: { label: 'Manual entry', excerpt: '' },
      warnings: [],
      included: true
    };
    setDraft((current) => [item, ...(current ?? [])]);
    setManual({ ...EMPTY_MANUAL, kind: manual.kind });
    setManualError('');
    setImportNotice('Manual item added. Check its date and required fields, then review the plan.');
    markChanged();
  }

  function clearDraft() {
    jobGeneration.current += 1;
    abortController.current?.abort();
    abortController.current = null;
    setExtracting(false);
    setProgress(null);
    setDraft(null);
    setPages([]);
    setPastedPages([]);
    setPasteText('');
    setPasteLabel('');
    setFileNames([]);
    setSelectedFiles([]);
    setParseWarnings([]);
    setImportNotice('');
    setImportError('');
    setFormError('');
    setReview(null);
    setConfirmed(false);
    setReviewNotice('');
  }

  function seedFromPublished() {
    if (!plan || plan.items.length === 0) return;
    if (draft && draft.length > 0) {
      setImportNotice('Clear the current draft before loading the published items.');
      return;
    }
    const items = plan.items.map((item): DraftItem => ({
      id: item.id,
      kind: item.kind,
      title: item.title,
      date: item.date,
      time: item.time,
      endTime: item.endTime,
      location: item.location,
      source: item.source ?? { label: 'Manual entry', excerpt: '' },
      warnings: [],
      included: true
    }));
    setDraft(items);
    setPages([]);
    setParseWarnings([]);
    setImportNotice('Published items are now a draft. Nothing changes for students until you review and publish again.');
    setReview(null);
    setConfirmed(false);
  }

  function openReview() {
    setFormError('');
    setReviewNotice('');
    if (!classId || !validWeek) {
      setFormError('Choose a class and a Monday week before reviewing.');
      return;
    }
    if (included.length === 0) {
      setFormError('Include at least one item before reviewing the plan.');
      return;
    }
    const problems: string[] = [];
    included.forEach((item) => {
      const previous = plan?.items.find((entry) => entry.id === item.id);
      if (previous && previous.kind !== item.kind) {
        problems.push(
          `${item.title.trim() || KIND_LABELS[item.kind]} — The type cannot change for an existing published item with the same ID. Remove it and add a new item instead.`
        );
        return;
      }
      const found = itemProblems(item);
      if (found.length > 0) {
        problems.push(`${item.title.trim() || KIND_LABELS[item.kind]} — ${found.join(' ')}`);
      }
    });
    if (problems.length > 0) {
      setFormError(`Before reviewing: ${problems.join(' ')}`);
      return;
    }
    const items = buildPayload(draft ?? []);
    const warnings = unique([
      ...parseWarnings,
      ...included.flatMap((item) => item.warnings)
    ]);
    setReview({
      signature: signatureOf(classId, weekStart, items),
      baseVersion: plan?.version ?? 0,
      classId,
      classTitle,
      weekStart,
      items,
      warnings
    });
    setConfirmed(false);
    setPublishError('');
  }

  async function publish() {
    if (!review || publishing) return;
    if (!confirmed) {
      setPublishError('Confirm that you reviewed the items before publishing.');
      return;
    }
    const items = buildPayload(draft ?? []);
    if (signatureOf(classId, weekStart, items) !== review.signature) {
      setReview(null);
      setConfirmed(false);
      setReviewNotice('Plan changed. Review the updated draft again before publishing.');
      return;
    }
    setPublishing(true);
    setPublishError('');
    const identityAtStart = identity;
    const target = `${classId}:${weekStart}`;
    try {
      const response = await api<{ item: Plan | null; warnings?: string[] }>(
        `/classes/${classId}/weekly-plans/${weekStart}`,
        { expectedVersion: review.baseVersion, reviewed: true, items: review.items },
        'PUT'
      );
      if (!alive.current || identity !== identityAtStart || `${classId}:${weekStart}` !== target) return;
      if (
        !response.item ||
        response.item.classId !== classId ||
        response.item.weekStart !== weekStart ||
        !Array.isArray(response.item.items)
      ) {
        throw new Error('The server did not return the saved weekly plan. Refresh before treating this as published.');
      }
      const saved = normalizePlan(response.item);
      setPlan(saved);
      setPublishWarnings(unique(Array.isArray(response.warnings) ? response.warnings : []));
      setSuccess(
        `Published version ${saved.version} for ${saved.classTitle || classTitle} · week of ${weekRangeShort(saved.weekStart)}. Approved students can now read the reviewed items in Weekly plan.`
      );
      setDraft(null);
      setPages([]);
      setPastedPages([]);
      setPasteText('');
      setPasteLabel('');
      setFileNames([]);
      setSelectedFiles([]);
      setProgress(null);
      setParseWarnings([]);
      setImportNotice('');
      setImportError('');
      setFormError('');
      setReview(null);
      setConfirmed(false);
      setReviewNotice('');
      setPublishTick((value) => value + 1);
    } catch (error) {
      if (!alive.current || identity !== identityAtStart) return;
      const message = messageOf(error, 'The weekly plan could not be published.');
      setPublishError(message);
      setConfirmed(false);
      if (/version|conflict|stale|newer|published again|changed since/i.test(message)) {
        setAttempt((value) => value + 1);
      }
    } finally {
      if (alive.current && identity === identityAtStart) setPublishing(false);
    }
  }

  function changeWeek(value: string) {
    if (!value) {
      setWeekStart('');
      setWeekError('Choose the Monday that starts this week.');
      return;
    }
    if (!isMonday(value)) {
      setWeekStart(value);
      setWeekError('Weeks start on Monday. Choose the Monday date for this plan.');
      return;
    }
    setWeekError('');
    setWeekStart(value);
  }

  function stepWeek(days: number) {
    const base = isMonday(weekStart) ? weekStart : todayWeek;
    changeWeek(addDays(base, days));
  }

  /* ------------------------------- render -------------------------------- */

  if (!permitted) {
    return (
      <section className="community-panel weekly-plan-panel" aria-labelledby="weekly-plan-heading">
        <h1 id="weekly-plan-heading">Weekly plan</h1>
        <p className="community-error" role="alert">
          Weekly plan is for approved students and the teachers who own their classes. Parent and administrator accounts do not have this view.
        </p>
      </section>
    );
  }

  const showContextPrompt = !classId;
  const planVersionText = plan ? `version ${plan.version}` : '';
  const planPublishedText = plan ? publishedLabel(plan.publishedAt) : '';
  const selectedWeekPast = validWeek && weekStart < todayWeek;
  const currentWeek = validWeek && weekStart === todayWeek;
  const reviewStale = Boolean(
    review &&
    (plan?.version !== undefined && plan.version !== review.baseVersion ||
      signatureOf(classId, weekStart, buildPayload(draft ?? [])) !== review.signature)
  );
  const sourceExcerptCount = review ? review.items.filter((item) => item.source.excerpt.trim()).length : 0;
  const diff = review ? diffAgainstPlan(included, plan) : { entries: [], leftOut: [] };
  const addedCount = diff.entries.filter((entry) => entry.status === 'added').length;
  const changedCount = diff.entries.filter((entry) => entry.status === 'changed').length;
  const unchangedCount = diff.entries.filter((entry) => entry.status === 'unchanged').length;

  return (
    <section className="community-panel weekly-plan-panel" aria-labelledby="weekly-plan-heading">
      <header className="weekly-plan-head">
        <div>
          <p className="community-eyebrow">PLAN THE WEEK · STAY AHEAD</p>
          <h1 id="weekly-plan-heading">Weekly plan</h1>
          <p>
            {teach
              ? 'Turn one selected class page into a reviewed week. Nothing is published until you check the items and confirm.'
              : 'What your teacher published for one approved class and one calendar week.'}
          </p>
          <div className="weekly-plan-head-badges">
            <span className="weekly-plan-pill"><CalendarRange size={15} /> One calendar week — not a wait time</span>
            <span className="weekly-plan-pill">
              {teach ? <ListChecks size={15} /> : <CheckCircle2 size={15} />}
              {teach ? 'You review before publishing' : 'Published by your teacher'}
            </span>
            <span className="weekly-plan-pill"><ShieldCheck size={15} /> Past weeks stay available</span>
          </div>
        </div>
        <button
          type="button"
          className="secondary weekly-plan-refresh"
          onClick={() => setAttempt((value) => value + 1)}
          disabled={classesLoading || planLoading}
        >
          <RefreshCw size={16} /> {classesLoading || planLoading ? 'Refreshing…' : 'Refresh'}
        </button>
      </header>

      {classesError ? (
        <div className="community-error weekly-plan-error" role="alert">
          <p>{classesError}</p>
          <button type="button" className="secondary" onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </button>
        </div>
      ) : null}

      <section className="community-card weekly-plan-context" aria-labelledby="weekly-plan-context-heading">
        <div className="weekly-plan-context-head">
          <div>
            <h2 id="weekly-plan-context-heading">Class and week</h2>
            <p className="community-muted">
              {teach
                ? 'Only classes you own appear. The server rechecks ownership and class membership when you publish.'
                : 'Only approved classes appear. Ask your teacher if a class is missing.'}
            </p>
          </div>
          <span className={`weekly-plan-week-flag ${selectedWeekPast ? 'is-past' : currentWeek ? 'is-current' : ''}`}>
            {selectedWeekPast ? 'Past week · history' : currentWeek ? 'This week' : validWeek ? 'Upcoming week' : 'Invalid week'}
          </span>
        </div>

        {classesLoading ? <p role="status">Loading your classes…</p> : null}
        {!classesLoading && classes.length === 0 && !classesError ? (
          <div className="weekly-plan-no-class">
            <p>
              {teach
                ? 'You do not own an active class yet, so there is no class to publish for.'
                : 'You are not approved in an active class yet, so there is no weekly plan to show.'}
            </p>
            {onNavigate ? (
              <button type="button" className="secondary" onClick={() => onNavigate('classes')}>
                Open Classes <ArrowRight size={15} />
              </button>
            ) : null}
          </div>
        ) : null}

        {classes.length > 0 ? (
          <div className="weekly-plan-context-grid">
            <div>
              <label htmlFor="weekly-plan-class">Class</label>
              <select
                id="weekly-plan-class"
                value={classId}
                onChange={(event) => {
                  setWeekError('');
                  setClassId(event.target.value);
                }}
              >
                <option value="">Choose a class</option>
                {classes.map((classroom) => (
                  <option key={classroom.id} value={classroom.id}>{classroom.title}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="weekly-plan-week">Week starting (Monday)</label>
              <input
                id="weekly-plan-week"
                type="date"
                value={weekStart}
                aria-describedby="weekly-plan-week-help"
                onChange={(event) => changeWeek(event.target.value)}
              />
              <p id="weekly-plan-week-help" className="community-muted weekly-plan-week-help">
                Choose the Monday that starts the plan. A past week opens as history.
              </p>
            </div>
            <div className="weekly-plan-week-preview">
              <span>Selected week</span>
              <strong>{validWeek ? weekRangeLong(weekStart) : 'No valid week selected'}</strong>
              {weekError ? <p className="weekly-plan-inline-error" role="alert">{weekError}</p> : null}
            </div>
          </div>
        ) : null}

        <div className="weekly-plan-week-nav">
          <button type="button" className="secondary" onClick={() => stepWeek(-7)}>← Previous week</button>
          <button type="button" className="secondary" onClick={() => changeWeek(todayWeek)}>This week</button>
          <button type="button" className="secondary" onClick={() => stepWeek(7)}>Next week →</button>
        </div>
      </section>

      {planError ? (
        <div className="community-error weekly-plan-error" role="alert">
          <p>{planError}</p>
          <button type="button" className="secondary" onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </button>
        </div>
      ) : null}

      {success ? <p className="community-notice weekly-plan-success" role="status">{success}</p> : null}
      {publishWarnings.length > 0 ? (
        <section className="weekly-plan-server-warnings" aria-label="Publication warnings">
          <h2><TriangleAlert size={17} /> Publication warnings</h2>
          <ul>
            {publishWarnings.map((warning, index) => <li key={`publish-warning-${index}`}>{warning}</li>)}
          </ul>
          <p className="community-muted">
            These are the server's actual warnings. Items left out here were not silently deleted, and this page does not claim that linked Assignments or Extra help records were removed.
          </p>
        </section>
      ) : null}

      <div className="weekly-plan-layout">
        <div className="weekly-plan-main">
          {planLoading ? (
            <section className="community-card weekly-plan-loading" aria-live="polite">
              <p role="status">Checking the published plan for this week…</p>
            </section>
          ) : null}

          {!planLoading && showContextPrompt ? (
            <section className="community-card weekly-plan-empty">
              <CalendarRange size={30} />
              <h2>Choose a class and a week</h2>
              <p>Weekly plans belong to one class and one Monday-based calendar week. Choose both above to see or build one.</p>
            </section>
          ) : null}

          {!planLoading && !showContextPrompt && validWeek && !planError ? (
            teach ? (
              <>
                <section className="community-card weekly-plan-published" aria-labelledby="weekly-plan-published-heading">
                  <div className="weekly-plan-card-head">
                    <div>
                      <h2 id="weekly-plan-published-heading">Current published plan</h2>
                      <p className="community-muted">
                        {plan
                          ? `${classTitle} · ${weekRangeLong(plan.weekStart)} · ${planVersionText}${planPublishedText ? ` · published ${planPublishedText}` : ''}`
                          : `${classTitle || 'Selected class'} · ${weekRangeLong(weekStart)}`}
                      </p>
                    </div>
                    {plan && plan.items.length > 0 && !draft?.length ? (
                      <button type="button" className="secondary" onClick={seedFromPublished}>
                        Edit published items in a draft
                      </button>
                    ) : null}
                  </div>

                  {!plan ? (
                    <div className="weekly-plan-published-empty">
                      <h3>No plan published for this week yet</h3>
                      <p>
                        Students see nothing for this week until you review and confirm publication. Import a page below,
                        then choose what belongs in the plan. Students see it only after you review and confirm publication.
                      </p>
                    </div>
                  ) : plan.items.length === 0 ? (
                    <p className="community-muted">This plan was published with no items.</p>
                  ) : (
                    <ul className="weekly-plan-published-list">
                      {plan.items.map((item) => (
                        <PublishedRow key={item.id} item={item} teach onNavigate={onNavigate} />
                      ))}
                    </ul>
                  )}
                  {plan ? (
                    <p className="community-muted weekly-plan-published-note">
                      Source excerpts are visible only to you. Students receive the published item fields without private import text.
                    </p>
                  ) : null}
                </section>

                <section className="community-card weekly-plan-import" aria-labelledby="weekly-plan-import-heading">
                  <div className="weekly-plan-card-head">
                    <div>
                      <h2 id="weekly-plan-import-heading">Import the selected week</h2>
                      <p className="community-muted">
                        Upload only the page or screenshots for this class and week — not a whole notebook or section.
                        PDF, PNG/JPG images and plain text are read locally in this browser.
                      </p>
                    </div>
                    <span className="weekly-plan-local-pill"><ShieldCheck size={14} /> Local extraction</span>
                  </div>

                  <div className="weekly-plan-source-grid">
                    <div className="weekly-plan-upload-pane">
                      <label className="weekly-plan-drop" htmlFor="weekly-plan-files">
                        <FileUp size={22} />
                        <strong>Upload weekly plan pages</strong>
                        <span>PDF, PNG/JPG, GIF, BMP, WebP or .txt/.md</span>
                      </label>
                      <input
                        id="weekly-plan-files"
                        className="weekly-plan-file-input"
                        type="file"
                        multiple
                        aria-label="Upload weekly plan files"
                        accept=".pdf,.png,.jpg,.jpeg,.webp,.gif,.bmp,.txt,.md,.markdown,application/pdf,image/png,image/jpeg,image/webp,image/gif,image/bmp,text/plain,text/markdown"
                        onChange={(event) => {
                          const files = Array.from(event.target.files ?? []);
                          event.target.value = '';
                          void runFiles(files);
                        }}
                      />
                      <p className="community-muted weekly-plan-limit-note">
                        Maximum 30 MB per file. Native .one files and private OneNote links cannot be read; export the page instead.
                      </p>
                      {fileNames.length > 0 ? (
                        <ul className="weekly-plan-file-list" aria-label="Selected files">
                          {fileNames.map((name) => <li key={name}><FileText size={14} /> {name}</li>)}
                        </ul>
                      ) : null}
                      {selectedFiles.length > 0 && importError && !extracting ? (
                        <button
                          type="button"
                          className="secondary weekly-plan-retry"
                          onClick={() => void runFiles(selectedFiles)}
                        >
                          Retry selected files
                        </button>
                      ) : null}
                    </div>

                    <div className="weekly-plan-paste-pane">
                      <label htmlFor="weekly-plan-paste-label">Page label (optional)</label>
                      <input
                        id="weekly-plan-paste-label"
                        value={pasteLabel}
                        maxLength={120}
                        placeholder="e.g. Algebra I — week of Sep 21"
                        onChange={(event) => setPasteLabel(event.target.value)}
                      />
                      <label htmlFor="weekly-plan-paste-text">Paste weekly plan text</label>
                      <textarea
                        id="weekly-plan-paste-text"
                        rows={6}
                        value={pasteText}
                        placeholder="Paste the visible text of one selected weekly page."
                        onChange={(event) => setPasteText(event.target.value)}
                      />
                      <div className="weekly-plan-paste-actions">
                        <button type="button" className="secondary" onClick={addPastedPage}>Add pasted page</button>
                        <button
                          type="button"
                          className="primary"
                          onClick={extractPastedPages}
                          disabled={pastedPages.length === 0 || extracting}
                        >
                          Extract from pasted page{pastedPages.length === 1 ? '' : 's'}
                        </button>
                      </div>
                      {pastedPages.length > 0 ? (
                        <ul className="weekly-plan-pasted-list" aria-label="Pasted pages">
                          {pastedPages.map((page, index) => (
                            <li key={`${page.label}-${index}`}>
                              <span>{page.label}<small>{page.text.length.toLocaleString()} characters</small></span>
                              <button
                                type="button"
                                className="quiet"
                                aria-label={`Remove pasted page ${page.label}`}
                                onClick={() => setPastedPages((current) => current.filter((_, entryIndex) => entryIndex !== index))}
                              >
                                Remove
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  </div>

                  {progress ? (
                    <div className="weekly-plan-progress" aria-live="polite">
                      <p role="status">{progress.stage} · {progress.file} · {Math.round(progress.fraction * 100)}%</p>
                      <progress aria-label="Weekly plan extraction progress" value={progress.fraction} max={1} />
                      <button type="button" className="secondary" onClick={cancelExtraction}>Cancel extraction</button>
                    </div>
                  ) : null}

                  {importError ? <p className="community-error" role="alert">{importError}</p> : null}
                  {importNotice ? <p className="community-notice weekly-plan-import-notice" role="status">{importNotice}</p> : null}

                  {parseWarnings.length > 0 ? (
                    <ul className="weekly-plan-warnings" aria-label="Extraction warnings">
                      {parseWarnings.map((warning, index) => (
                        <li key={`parse-warning-${index}`}><TriangleAlert size={14} /> {warning}</li>
                      ))}
                    </ul>
                  ) : null}

                  <details className="weekly-plan-patterns">
                    <summary>Supported page patterns</summary>
                    <p className="community-muted">
                      This is conservative text/OCR extraction, not generative AI or universal layout recognition.
                      It can recognize explicit cues such as “Due Friday”, a dated deadline (“Due Oct 3”),
                      an announced “Quiz on Oct 3”, weekday headings with dates, and extra-help ranges such as
                      “Extra help Tuesday 3:00–3:45 in Room 204”. A Tuesday heading alone is not treated as a deadline.
                      “No homework” and “review for a quiz” do not create new tasks. Column layouts, contradictory dates,
                      missing times and ambiguous associations stay for your manual review.
                    </p>
                  </details>

                  {pages.length > 0 ? (
                    <div className="weekly-plan-source-read">
                      <strong>Source read locally</strong>
                      <ul>
                        {pages.map((page, index) => (
                          <li key={`${page.label}-${index}`}>
                            {page.label} <span>{page.text.length.toLocaleString()} characters</span>
                          </li>
                        ))}
                      </ul>
                      <p className="community-muted">
                        The original file or pasted text stays in this browser. It is not uploaded. Only included item fields
                        and their short source excerpts are sent when you explicitly publish.
                      </p>
                    </div>
                  ) : null}
                </section>

                <section className="community-card weekly-plan-draft" aria-labelledby="weekly-plan-draft-heading">
                  <div className="weekly-plan-card-head">
                    <div>
                      <h2 id="weekly-plan-draft-heading">Review draft items</h2>
                      <p className="community-muted">
                        {draft === null
                          ? 'No draft yet. Import a page or add an item manually.'
                          : `${included.length} of ${draft.length} draft ${draft.length === 1 ? 'item' : 'items'} included. Check dates, type and wording before publishing.`}
                      </p>
                    </div>
                    {draft?.length ? (
                      <button type="button" className="secondary" onClick={clearDraft}>Clear draft</button>
                    ) : null}
                  </div>

                  {reviewNotice ? <p className="community-notice weekly-plan-review-notice" role="status">{reviewNotice}</p> : null}
                  {formError ? <p className="community-error" role="alert">{formError}</p> : null}

                  {draft === null ? (
                    <div className="weekly-plan-draft-empty">
                      <Info size={18} />
                      <p>Items appear here only after you extract the selected page or add one manually. No sample items are created for an uploaded document.</p>
                    </div>
                  ) : draft.length === 0 ? (
                    <p className="community-muted">This draft has no items. Add one manually below.</p>
                  ) : (
                    <div className="weekly-plan-item-list">
                      {draft.map((item) => (
                        <DraftCard
                          key={item.id}
                          item={item}
                          onChange={updateDraft}
                          onRemove={removeDraft}
                          onToggle={toggleDraft}
                        />
                      ))}
                    </div>
                  )}

                  <form className="weekly-plan-manual" onSubmit={addManualItem}>
                    <h3>Add an item manually</h3>
                    <p className="community-muted">
                      Use this when a date is incomplete or the page is unreadable. Manual entries are not given a fake source excerpt.
                    </p>
                    <div className="weekly-plan-manual-grid">
                      <div>
                        <label htmlFor="weekly-plan-manual-kind">Manual item type</label>
                        <select
                          id="weekly-plan-manual-kind"
                          value={manual.kind}
                          onChange={(event) => setManual({ ...manual, kind: event.target.value as Kind })}
                        >
                          {KIND_ORDER.map((kind) => (
                            <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>
                          ))}
                        </select>
                      </div>
                      <div className="weekly-plan-field-wide">
                        <label htmlFor="weekly-plan-manual-title">Manual item title</label>
                        <input
                          id="weekly-plan-manual-title"
                          value={manual.title}
                          maxLength={120}
                          onChange={(event) => setManual({ ...manual, title: event.target.value })}
                        />
                      </div>
                      <div>
                        <label htmlFor="weekly-plan-manual-date">Manual item date</label>
                        <input
                          id="weekly-plan-manual-date"
                          type="date"
                          value={manual.date}
                          onChange={(event) => setManual({ ...manual, date: event.target.value })}
                        />
                      </div>
                      <div>
                        <label htmlFor="weekly-plan-manual-time">Manual item start time</label>
                        <input
                          id="weekly-plan-manual-time"
                          type="time"
                          value={manual.time}
                          onChange={(event) => setManual({ ...manual, time: event.target.value })}
                        />
                      </div>
                      <div>
                        <label htmlFor="weekly-plan-manual-end">Manual item end time</label>
                        <input
                          id="weekly-plan-manual-end"
                          type="time"
                          value={manual.endTime}
                          onChange={(event) => setManual({ ...manual, endTime: event.target.value })}
                        />
                      </div>
                      <div>
                        <label htmlFor="weekly-plan-manual-location">Manual item location</label>
                        <input
                          id="weekly-plan-manual-location"
                          value={manual.location}
                          maxLength={160}
                          onChange={(event) => setManual({ ...manual, location: event.target.value })}
                        />
                      </div>
                    </div>
                    {manualError ? <p className="community-error" role="alert">{manualError}</p> : null}
                    <button type="submit" className="secondary">Add manual item</button>
                  </form>

                  {draft && draft.length > 0 ? (
                    <div className="weekly-plan-publish-bar">
                      <div>
                        <strong>Ready to review?</strong>
                        <p className="community-muted">
                          Review shows what changes, what is left out and which source excerpts will be saved.
                        </p>
                      </div>
                      <button
                        type="button"
                        className="primary"
                        onClick={openReview}
                        disabled={included.length === 0 || extracting}
                      >
                        Review &amp; publish
                      </button>
                    </div>
                  ) : null}
                </section>
              </>
            ) : (
              <section className="community-card weekly-plan-student" aria-labelledby="weekly-plan-student-heading">
                <div className="weekly-plan-card-head">
                  <div>
                    <h2 id="weekly-plan-student-heading">{classTitle || 'Selected class'}</h2>
                    <p className="community-muted">
                      {weekRangeLong(weekStart)}
                      {plan ? ` · ${planVersionText}${planPublishedText ? ` · published ${planPublishedText}` : ''}` : ''}
                    </p>
                  </div>
                  <span className={`weekly-plan-week-flag ${selectedWeekPast ? 'is-past' : currentWeek ? 'is-current' : ''}`}>
                    {selectedWeekPast ? 'Past week · history' : currentWeek ? 'This week' : 'Upcoming week'}
                  </span>
                </div>

                {!plan ? (
                  <div className="community-empty weekly-plan-student-empty">
                    <CalendarRange size={30} />
                    <h3>No weekly plan published for this week</h3>
                    <p>Your teacher has not published a plan for this class and week. Past weeks can still be opened from the history list.</p>
                  </div>
                ) : plan.items.length === 0 ? (
                  <p className="community-muted">The published plan for this week has no items.</p>
                ) : (
                  <>
                    {STUDENT_SECTIONS.map((section) => {
                      const items = plan.items.filter((item) => item.kind === section.kind);
                      if (items.length === 0) return null;
                      return (
                        <section className="weekly-plan-student-section" key={section.kind} aria-labelledby={`weekly-plan-student-${section.kind}`}>
                          <div className="weekly-plan-student-section-head">
                            <div>
                              <h3 id={`weekly-plan-student-${section.kind}`}>{section.title}</h3>
                              <p className="community-muted">{section.copy}</p>
                            </div>
                            <span className="weekly-plan-count">{items.length}</span>
                          </div>
                          <ul className="weekly-plan-student-list">
                            {items.map((item) => (
                              <li key={item.id} className={`weekly-plan-student-item is-${item.kind}`}>
                                <div className="weekly-plan-student-date">
                                  {item.date ? (
                                    <>
                                      <span>{new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(parseIsoDate(item.date) ?? new Date())}</span>
                                      <strong>{new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(parseIsoDate(item.date) ?? new Date())}</strong>
                                    </>
                                  ) : (
                                    <span>No date</span>
                                  )}
                                </div>
                                <div className="weekly-plan-student-body">
                                  <div className="weekly-plan-student-title">
                                    <KindBadge kind={item.kind} />
                                    <h4>{item.title || 'Untitled item'}</h4>
                                  </div>
                                  <p>
                                    {item.time || item.endTime ? `${timeRange(item.time, item.endTime)}${item.location ? ' · ' : ''}` : ''}
                                    {item.location}
                                  </p>
                                  {item.kind === 'assessment' ? (
                                    <p className="community-muted">Announced assessment. Check Assignments for any work your teacher adds separately.</p>
                                  ) : null}
                                  <div className="weekly-plan-student-actions">
                                    {item.assignmentId && onNavigate ? (
                                      <button
                                        type="button"
                                        className="quiet"
                                        aria-label={`Open Assignments for ${item.title}`}
                                        onClick={() => onNavigate('homework')}
                                      >
                                        Open Assignments <ArrowRight size={14} />
                                      </button>
                                    ) : null}
                                    {item.extraHelpId && onNavigate ? (
                                      <button
                                        type="button"
                                        className="quiet"
                                        aria-label={`Open Extra help for ${item.title}`}
                                        onClick={() => onNavigate('extra-help')}
                                      >
                                        Open Extra help <ArrowRight size={14} />
                                      </button>
                                    ) : null}
                                    {item.kind === 'topic' ? (
                                      <span className="weekly-plan-topic-note"><BookOpen size={14} /> Lesson topic</span>
                                    ) : null}
                                  </div>
                                </div>
                              </li>
                            ))}
                          </ul>
                        </section>
                      );
                    })}
                    <p className="weekly-plan-student-footnote">
                      This is your teacher's weekly overview. Assignments and Extra help are the source of truth for actual work, submissions and sessions.
                    </p>
                  </>
                )}
              </section>
            )
          ) : null}
        </div>

        <aside className="weekly-plan-side">
          <section className="community-card weekly-plan-week-card" aria-labelledby="weekly-plan-week-explainer">
            <h2 id="weekly-plan-week-explainer">What “one week” means</h2>
            <p className="weekly-plan-side-week">{validWeek ? weekRangeLong(weekStart) : 'Choose a valid Monday'}</p>
            <p>
              A weekly plan covers Monday–Friday of the selected calendar week. “One week” is the plan's span,
              not a waiting period and not a subscription that hides old plans. Earlier weeks remain available in history.
            </p>
            <p className="community-muted">A Tuesday heading is not treated as a deadline unless the page gives a due cue.</p>
          </section>

          <section className="community-card weekly-plan-history" aria-labelledby="weekly-plan-history-heading">
            <h2 id="weekly-plan-history-heading">Published weeks</h2>
            {summariesError ? <p className="community-muted">{summariesError}</p> : null}
            {summariesTruncated ? (
              <p className="community-muted">Only a limited list of published weeks is shown. Open a specific week above to read it.</p>
            ) : null}
            {!classId ? (
              <p className="community-muted">Choose a class to see its published weeks.</p>
            ) : classSummaries.length === 0 ? (
              <p className="community-muted">No published weeks are listed for this class yet.</p>
            ) : (
              <ul className="weekly-plan-history-list">
                {classSummaries.map((summary) => (
                  <li key={`${summary.classId}-${summary.weekStart}`}>
                    <button
                      type="button"
                      className={summary.weekStart === weekStart ? 'is-current' : ''}
                      aria-pressed={summary.weekStart === weekStart}
                      onClick={() => changeWeek(summary.weekStart)}
                    >
                      <span>{weekRangeShort(summary.weekStart)}</span>
                      <small>version {summary.version} · {summary.itemCount} {summary.itemCount === 1 ? 'item' : 'items'}</small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="community-card weekly-plan-privacy" aria-labelledby="weekly-plan-privacy-heading">
            <h2 id="weekly-plan-privacy-heading">What stays private</h2>
            <p>
              {teach
                ? 'The original PDF, screenshots and pasted text stay in this browser. Only your selected reviewed fields and their short source excerpts are saved to the class record.'
                : 'You see published topics, deadlines, assessments and extra help. Teacher source excerpts and private import text are not included in your view.'}
            </p>
            <p className="community-muted">
              Weekly plan is an overview. It does not import an entire notebook and is not live OneNote synchronization.
            </p>
          </section>
        </aside>
      </div>

      {review ? (
        <div className="community-dialog-backdrop">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="weekly-plan-review-title"
            className="community-dialog weekly-plan-dialog"
          >
            <div className="weekly-plan-dialog-head">
              <div>
                <p className="community-eyebrow">LAST CHECK · EXPLICIT PUBLICATION</p>
                <h2 id="weekly-plan-review-title">Review weekly plan</h2>
                <p className="community-muted">
                  {review.classTitle || 'Selected class'} · {weekRangeLong(review.weekStart)}
                </p>
              </div>
              <button
                type="button"
                className="quiet weekly-plan-dialog-close"
                onClick={() => { setReview(null); setConfirmed(false); setPublishError(''); }}
                aria-label="Close review"
              >
                <X size={18} />
              </button>
            </div>

            {reviewStale ? (
              <p className="community-error" role="alert">
                This plan changed after you opened review. Your confirmation is cleared. Close review, check the latest published plan and review again.
              </p>
            ) : null}
            {publishError ? <p className="community-error" role="alert">{publishError}</p> : null}

            <div className="weekly-plan-review-counts" aria-label="Change summary">
              <span><strong>{review.items.length}</strong> to publish</span>
              <span><strong>{addedCount}</strong> new</span>
              <span><strong>{changedCount}</strong> updated</span>
              <span><strong>{unchangedCount}</strong> unchanged</span>
              <span><strong>{diff.leftOut.length}</strong> left out</span>
            </div>

            <section className="weekly-plan-review-section" aria-labelledby="weekly-plan-review-changes">
              <h3 id="weekly-plan-review-changes">Changes since {plan ? `version ${review.baseVersion}` : 'the first publication'}</h3>
              <ul className="weekly-plan-change-list">
                {diff.entries.map((entry) => (
                  <li key={`change-${entry.item.id}`} className={`is-${entry.status}`}>
                    <span>{entry.status === 'added' ? 'New' : entry.status === 'changed' ? 'Updated' : 'Unchanged'}</span>
                    <strong>{entry.item.title || 'Untitled item'}</strong>
                    {entry.status === 'changed' ? <small>Changed: {entry.changes.join(', ')}</small> : null}
                  </li>
                ))}
              </ul>
              {diff.leftOut.length > 0 ? (
                <div className="weekly-plan-left-out">
                  <h4>Left out of this plan ({diff.leftOut.length})</h4>
                  <ul>
                    {diff.leftOut.map((item) => <li key={`left-out-${item.id}`}>{item.title || 'Untitled item'}</li>)}
                  </ul>
                  <p>
                    Publishing this plan does not delete those existing records. Any linked assignment or extra-help session
                    stays in its destination panel and must be managed there; this page does not claim otherwise.
                  </p>
                </div>
              ) : null}
            </section>

            <section className="weekly-plan-review-section" aria-labelledby="weekly-plan-review-items">
              <h3 id="weekly-plan-review-items">Items to publish</h3>
              <ol className="weekly-plan-review-items">
                {review.items.map((item) => (
                  <li key={`review-${item.id}`}>
                    <KindBadge kind={item.kind} />
                    <div>
                      <strong>{item.title}</strong>
                      <p className="community-muted">
                        {item.date ? dateLabel(item.date) : 'No date'}
                        {item.time || item.endTime ? ` · ${timeRange(item.time, item.endTime)}` : ''}
                        {item.location ? ` · ${item.location}` : ''}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
              {review.warnings.length > 0 ? (
                <ul className="weekly-plan-warnings" aria-label="Warnings to keep in mind">
                  {review.warnings.map((warning, index) => (
                    <li key={`review-warning-${index}`}><TriangleAlert size={14} /> {warning}</li>
                  ))}
                </ul>
              ) : null}
            </section>

            <section className="weekly-plan-review-section weekly-plan-disclosure" aria-labelledby="weekly-plan-review-saved">
              <h3 id="weekly-plan-review-saved">What will be saved</h3>
              <p>
                Only the {review.items.length} included {review.items.length === 1 ? 'item' : 'items'} are sent: type, title,
                date, start and end time, location, and the short source excerpt. The original PDF, screenshots, or pasted
                text stay in this browser; they are not uploaded. Approved students see the items without source excerpts.
              </p>
              <details>
                <summary>Source excerpts included ({sourceExcerptCount})</summary>
                {sourceExcerptCount === 0 ? (
                  <p className="community-muted">No source excerpts are included. Manual entries use “Manual entry” with an empty excerpt.</p>
                ) : (
                  <ul className="weekly-plan-review-sources">
                    {review.items.filter((item) => item.source.excerpt.trim()).map((item) => (
                      <li key={`source-${item.id}`}>
                        <strong>{item.title}</strong>
                        <span>{item.source.label}</span>
                        <q>{item.source.excerpt}</q>
                      </li>
                    ))}
                  </ul>
                )}
              </details>
              <p className="community-muted">
                Publishing also creates or updates the linked records in the existing Assignments and Extra help panels where
                the server supports them. Topics and announced assessments remain weekly-plan items; assessments are not invented homework.
              </p>
            </section>

            <label className="community-check weekly-plan-confirm">
              <input
                type="checkbox"
                checked={confirmed}
                disabled={reviewStale || publishing}
                onChange={(event) => setConfirmed(event.target.checked)}
              />
              <span>
                I have reviewed these items and understand that only these fields and source excerpts will be published.
              </span>
            </label>

            <div className="community-actions weekly-plan-dialog-actions">
              <button
                type="button"
                className="primary"
                onClick={() => void publish()}
                disabled={!confirmed || publishing || reviewStale}
              >
                {publishing ? 'Publishing…' : 'Publish weekly plan'}
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => { setReview(null); setConfirmed(false); setPublishError(''); }}
                disabled={publishing}
              >
                Cancel
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </section>
  );
}
