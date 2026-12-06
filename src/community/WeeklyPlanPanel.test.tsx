import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { WeeklyPlanPanel } from './WeeklyPlanPanel';
import { api } from './api';
import type { Viewer } from './api';
import { extractWeeklyPlan } from './weekly-plan-extract';
import { extractFiles } from '../import/index';

vi.mock('./api', () => ({ api: vi.fn() }));
vi.mock('./weekly-plan-extract', () => ({ extractWeeklyPlan: vi.fn() }));
vi.mock('../import/index', () => ({ extractFiles: vi.fn() }));

const WEEK = '2026-09-21';
const CLASS = { id: 'c1', title: 'Algebra I', archived: false };
const CLASS_TWO = { id: 'c2', title: 'Biology', archived: false };

const teacher: Viewer = {
  id: 't1',
  username: 'qa.teacher',
  displayName: 'QA Teacher',
  role: 'teacher',
  campus: 'rdhs',
  verified: true,
  leaderboardOptIn: false
};
const student: Viewer = {
  id: 's1',
  username: 'qa.student',
  displayName: 'QA Student',
  role: 'student',
  campus: 'rdhs',
  verified: true,
  leaderboardOptIn: false
};

interface MockOptions {
  classItems?: Array<{ id: string; title: string; archived?: boolean }>;
  plan?: unknown | ((classId: string, weekStart: string) => unknown);
  summaries?: unknown[];
  onPut?: (classId: string, weekStart: string, body: unknown) => unknown;
}

function install(options: MockOptions = {}) {
  const classItems = options.classItems ?? [CLASS];
  const summaries = options.summaries ?? [];
  vi.mocked(api).mockImplementation(async (path: string, body?: unknown, method?: string) => {
    if (path === '/classes') return { items: classItems } as never;
    if (path === '/weekly-plans') return { items: summaries } as never;
    const match = /^\/classes\/([^/]+)\/weekly-plans\/(\d{4}-\d{2}-\d{2})$/.exec(path);
    if (match) {
      const [, classId, weekStart] = match;
      if (method === 'PUT' && options.onPut) {
        return options.onPut(classId, weekStart, body) as never;
      }
      const value = typeof options.plan === 'function'
        ? (options.plan as (classId: string, weekStart: string) => unknown)(classId, weekStart)
        : options.plan ?? null;
      return { item: value } as never;
    }
    throw new Error(`Unexpected API request: ${method ?? 'GET'} ${path}`);
  });
}

function planItem(overrides: Record<string, unknown> = {}) {
  return {
    id: 'existing-1',
    kind: 'assignment',
    title: 'Read chapter 3',
    date: '2026-09-22',
    time: null,
    endTime: null,
    location: '',
    source: { label: 'Weekly page', excerpt: 'Due Tuesday: Read chapter 3' },
    ...overrides
  };
}

function publishedPlan(overrides: Record<string, unknown> = {}) {
  return {
    classId: 'c1',
    classTitle: 'Algebra I',
    weekStart: WEEK,
    version: 3,
    publishedAt: '2026-09-20T18:30:00.000Z',
    items: [planItem()],
    ...overrides
  };
}

function renderPanel(user: Viewer = teacher, onNavigate = vi.fn()) {
  return { onNavigate, ...render(<WeeklyPlanPanel user={user} onNavigate={onNavigate} />) };
}

async function chooseClass(classId = CLASS.id) {
  const select = await screen.findByLabelText('Class');
  fireEvent.change(select, { target: { value: classId } });
}

async function chooseWeek(weekStart = WEEK) {
  const input = await screen.findByLabelText('Week starting (Monday)');
  fireEvent.change(input, {
    target: { value: weekStart }
  });
}

async function addPastedPage(text = 'Due Tuesday: Read chapter 3', label = '') {
  if (label) {
    fireEvent.change(screen.getByLabelText('Page label (optional)'), { target: { value: label } });
  }
  fireEvent.change(screen.getByLabelText('Paste weekly plan text'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Add pasted page' }));
}

async function extractPasted() {
  fireEvent.click(await screen.findByRole('button', { name: /Extract from pasted page/i }));
}

async function openReview() {
  fireEvent.click(screen.getByRole('button', { name: 'Review & publish' }));
  return screen.findByRole('dialog', { name: 'Review weekly plan' });
}

function publishedFromBody(body: unknown, version = 1) {
  const value = body as { items: Array<Record<string, unknown>> };
  return {
    classId: 'c1',
    classTitle: 'Algebra I',
    weekStart: WEEK,
    version,
    publishedAt: '2026-09-21T20:00:00.000Z',
    items: value.items
  };
}

beforeEach(() => {
  install();
  vi.mocked(extractWeeklyPlan).mockReturnValue({ items: [], warnings: [] });
  vi.mocked(extractFiles).mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('teacher weekly plan flow', () => {
  it('chooses a class and a Monday week and explains that one week is a calendar span, not a wait', async () => {
    install({ classItems: [CLASS] });
    const { container } = renderPanel();

    expect(await screen.findByRole('heading', { name: 'Weekly plan' })).toBeTruthy();
    expect(screen.getByText(/one calendar week — not a wait time/i)).toBeTruthy();
    expect(screen.getByText(/not a waiting period/i)).toBeTruthy();
    expect(screen.getByText(/Earlier weeks remain available in history/i)).toBeTruthy();

    await chooseClass();
    await chooseWeek();

    expect(await screen.findByText('No plan published for this week yet')).toBeTruthy();
    expect(screen.getAllByText(/Sep 21.*Sep 25, 2026/).length).toBeGreaterThan(0);
    expect(container.textContent).toContain('Algebra I');
    expect(screen.getByText(/Students see it only after you review and confirm publication/i)).toBeTruthy();
  });

  it('runs real paste-source extraction into editable items and publishes only reviewed fields', async () => {
    let putBody: unknown;
    install({
      classItems: [CLASS],
      onPut: (_classId, _week, body) => {
        putBody = body;
        return {
          item: publishedFromBody(body, 1),
          warnings: ['The “Fractions review” item was left out of this plan, but any linked record was not deleted.']
        };
      }
    });
    vi.mocked(extractWeeklyPlan).mockReturnValue({
      items: [
        {
          id: 'a1',
          kind: 'assignment',
          title: 'Read chapter 3',
          date: '2026-09-22',
          time: null,
          endTime: null,
          location: '',
          source: { label: 'Pasted page 1', excerpt: 'Due Tuesday: Read chapter 3' },
          warnings: ['No time was found for this deadline.'],
          included: true
        },
        {
          id: 't1',
          kind: 'topic',
          title: 'Fractions review',
          date: null,
          time: null,
          endTime: null,
          location: '',
          source: { label: 'Pasted page 1', excerpt: 'We will review fractions.' },
          warnings: [],
          included: true
        }
      ],
      warnings: []
    });

    renderPanel();
    await chooseClass();
    await chooseWeek();
    await screen.findByText('No plan published for this week yet');

    await addPastedPage('Due Tuesday: Read chapter 3\nWe will review fractions.');
    await extractPasted();

    const article = await screen.findByRole('article', { name: /Draft item: Read chapter 3/ });
    expect(within(article).getByDisplayValue('Read chapter 3')).toBeTruthy();
    expect(within(article).getByText('No time was found for this deadline.')).toBeTruthy();
    expect(within(article).getByText('Due Tuesday: Read chapter 3')).toBeTruthy();

    fireEvent.change(within(article).getByLabelText('Title'), {
      target: { value: 'Read chapter 3 and annotate' }
    });

    const dialog = await openReview();
    expect(dialog.textContent).toContain('source excerpt');
    expect(dialog.textContent).toContain('original PDF, screenshots, or pasted text');
    const publish = within(dialog).getByRole('button', { name: 'Publish weekly plan' });
    expect(publish).toBeDisabled();

    fireEvent.click(within(dialog).getByRole('checkbox', { name: /I have reviewed/i }));
    expect(publish).not.toBeDisabled();
    fireEvent.click(publish);

    await waitFor(() => expect(putBody).toBeTruthy());
    expect(putBody).toEqual({
      expectedVersion: 0,
      reviewed: true,
      items: [
        {
          id: 'a1',
          kind: 'assignment',
          title: 'Read chapter 3 and annotate',
          date: '2026-09-22',
          time: null,
          endTime: null,
          location: '',
          source: { label: 'Pasted page 1', excerpt: 'Due Tuesday: Read chapter 3' }
        },
        {
          id: 't1',
          kind: 'topic',
          title: 'Fractions review',
          date: null,
          time: null,
          endTime: null,
          location: '',
          source: { label: 'Pasted page 1', excerpt: 'We will review fractions.' }
        }
      ]
    });
    expect(await screen.findByText(/Published version 1/)).toBeTruthy();
    expect(screen.getByText(/linked record was not deleted/i)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('blocks publication until incomplete assignment and extra-help items are completed', async () => {
    install({ classItems: [CLASS] });
    vi.mocked(extractWeeklyPlan).mockReturnValue({
      items: [
        {
          id: 'a1',
          kind: 'assignment',
          title: 'Chapter 4 problems',
          date: null,
          time: null,
          endTime: null,
          location: '',
          source: { label: 'Pasted page 1', excerpt: 'Chapter 4 problems' },
          warnings: ['The due date was not clear.'],
          included: true
        },
        {
          id: 'h1',
          kind: 'extra-help',
          title: 'Extra help',
          date: '2026-09-24',
          time: null,
          endTime: null,
          location: '',
          source: { label: 'Pasted page 1', excerpt: 'Extra help Thursday' },
          warnings: [],
          included: true
        }
      ],
      warnings: []
    });
    renderPanel();
    await chooseClass();
    await chooseWeek();
    await screen.findByText('No plan published for this week yet');
    await addPastedPage('Chapter 4 problems\nExtra help Thursday');
    await extractPasted();

    const assignment = await screen.findByRole('article', { name: /Draft item: Chapter 4 problems/ });
    expect(within(assignment).getByText(/Date is required/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Review & publish' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Chapter 4 problems.*Date is required/i);
    expect(alert.textContent).toMatch(/Extra help.*Location is required/i);
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.change(within(assignment).getByLabelText(/^Date/), {
      target: { value: '2026-09-23' }
    });
    const help = screen.getByRole('article', { name: /Draft item: Extra help/ });
    fireEvent.change(within(help).getByLabelText(/^Start time/), { target: { value: '15:30' } });
    fireEvent.change(within(help).getByLabelText(/^End time/), { target: { value: '16:15' } });
    fireEvent.change(within(help).getByLabelText(/^Location/), { target: { value: 'Room 204' } });

    const dialog = await openReview();
    expect(dialog).toBeTruthy();
  });

  it('invalidates the review confirmation whenever a draft item changes', async () => {
    install({ classItems: [CLASS] });
    vi.mocked(extractWeeklyPlan).mockReturnValue({
      items: [
        {
          id: 'a1',
          kind: 'assignment',
          title: 'Read chapter 3',
          date: '2026-09-22',
          time: null,
          endTime: null,
          location: '',
          source: { label: 'Pasted page 1', excerpt: 'Due Tuesday' },
          warnings: [],
          included: true
        }
      ],
      warnings: []
    });
    renderPanel();
    await chooseClass();
    await chooseWeek();
    await screen.findByText('No plan published for this week yet');
    await addPastedPage('Due Tuesday');
    await extractPasted();

    const article = await screen.findByRole('article', { name: /Draft item: Read chapter 3/ });
    await openReview();
    fireEvent.change(within(article).getByLabelText('Title'), {
      target: { value: 'Read chapter 3 carefully' }
    });

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText(/Plan changed\. Review the updated draft again before publishing/i)).toBeTruthy();

    const second = await openReview();
    expect(within(second).getAllByText('Read chapter 3 carefully').length).toBeGreaterThan(0);
  });

  it('aborts an older extraction and discards its result after the class changes', async () => {
    install({ classItems: [CLASS, CLASS_TWO] });
    let release!: (value: unknown) => void;
    let capturedSignal: AbortSignal | undefined;
    vi.mocked(extractFiles).mockImplementation((_files, _progress, signal) => {
      capturedSignal = signal;
      return new Promise((resolve) => { release = resolve; }) as never;
    });

    renderPanel();
    await chooseClass('c1');
    await chooseWeek();
    await screen.findByText('No plan published for this week yet');

    const fileInput = screen.getByLabelText('Upload weekly plan files');
    fireEvent.change(fileInput, {
      target: { files: [new File(['synthetic weekly page'], 'week.pdf', { type: 'application/pdf' })] }
    });
    await waitFor(() => expect(extractFiles).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Cancel extraction' })).toBeTruthy();

    await chooseClass('c2');
    await waitFor(() => expect(capturedSignal?.aborted).toBe(true));

    release({
      name: 'week.pdf',
      kind: 'pdf',
      pages: [{ number: 1, label: 'Page 1', text: 'OLD CLASS SOURCE Due Friday' }],
      warnings: []
    });

    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByText(/OLD CLASS SOURCE/)).toBeNull();
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel extraction' })).toBeNull();
    expect(await screen.findByText('No plan published for this week yet')).toBeTruthy();
  });

  it('keeps the selected file available for retry after a local extraction error', async () => {
    install({ classItems: [CLASS] });
    vi.mocked(extractFiles).mockRejectedValueOnce(new Error('The scanned page was unreadable.'));
    renderPanel();
    await chooseClass();
    await chooseWeek();
    await screen.findByText('No plan published for this week yet');

    const fileInput = screen.getByLabelText('Upload weekly plan files');
    fireEvent.change(fileInput, {
      target: { files: [new File(['synthetic weekly page'], 'week.pdf', { type: 'application/pdf' })] }
    });

    expect(await screen.findByText(/scanned page was unreadable/i)).toBeTruthy();
    expect(screen.getByText('week.pdf')).toBeTruthy();
    const retry = screen.getByRole('button', { name: 'Retry selected files' });
    vi.mocked(extractFiles).mockResolvedValueOnce([
      {
        name: 'week.pdf',
        kind: 'pdf',
        pages: [{ number: 1, label: 'Page 1', text: 'Due Friday: practice problems' }],
        warnings: []
      }
    ] as never);
    vi.mocked(extractWeeklyPlan).mockReturnValue({
      items: [
        {
          id: 'a1',
          kind: 'assignment',
          title: 'Practice problems',
          date: '2026-09-25',
          time: null,
          endTime: null,
          location: '',
          source: { label: 'week.pdf — Page 1', excerpt: 'Due Friday: practice problems' },
          warnings: [],
          included: true
        }
      ],
      warnings: []
    });
    fireEvent.click(retry);
    expect(await screen.findByRole('article', { name: /Draft item: Practice problems/ })).toBeTruthy();
    expect(extractFiles).toHaveBeenCalledTimes(2);
  });

  it('rejects native .one files and private OneNote links without pretending to sync', async () => {
    install({ classItems: [CLASS] });
    renderPanel();
    await chooseClass();
    await chooseWeek();
    await screen.findByText('No plan published for this week yet');

    const fileInput = screen.getByLabelText('Upload weekly plan files');
    fireEvent.change(fileInput, {
      target: { files: [new File(['binary'], 'week.one')] }
    });
    expect(await screen.findByText(/Native OneNote \.one files cannot be read/i)).toBeTruthy();
    expect(extractFiles).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Paste weekly plan text'), {
      target: { value: 'https://example-my.sharepoint.com/:o:/personal/private/onenote-section' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add pasted page' }));
    const urlAlert = await screen.findByRole('alert');
    expect(urlAlert.textContent).toMatch(/Private OneNote links cannot be read/i);
    expect(screen.getByRole('button', { name: /Extract from pasted page/i })).toBeDisabled();
    expect(extractWeeklyPlan).not.toHaveBeenCalled();
  });

  it('preserves stable IDs on a safe reimport and shows the left-out diff without promising deletion', async () => {
    let putBody: unknown;
    install({
      classItems: [CLASS],
      plan: publishedPlan({
        version: 3,
        items: [
          planItem(),
          planItem({
            id: 'existing-2',
            title: 'Practice worksheet',
            date: '2026-09-24',
            source: { label: 'Weekly page', excerpt: 'Worksheet due Thursday' }
          })
        ]
      }),
      onPut: (_classId, _week, body) => {
        putBody = body;
        return { item: publishedFromBody(body, 4), warnings: [] };
      }
    });
    vi.mocked(extractWeeklyPlan).mockReturnValue({
      items: [
        {
          id: 'fresh-id',
          kind: 'assignment',
          title: 'Read chapter 3',
          date: '2026-09-22',
          time: null,
          endTime: null,
          location: '',
          source: { label: 'Week page', excerpt: 'Due Tuesday: Read chapter 3' },
          warnings: [],
          included: true
        }
      ],
      warnings: []
    });

    renderPanel();
    await chooseClass();
    await chooseWeek();
    await screen.findByText(/Current published plan/i);
    expect(screen.getByText(/version 3/i)).toBeTruthy();

    await addPastedPage('Due Tuesday: Read chapter 3');
    await extractPasted();

    expect(await screen.findByText(/Matched to the existing “Read chapter 3” item by title, type and date/i)).toBeTruthy();
    const dialog = await openReview();
    expect(within(dialog).getByText(/Left out of this plan \(1\)/)).toBeTruthy();
    expect(dialog.textContent).toMatch(/does not delete/i);
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /I have reviewed/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish weekly plan' }));

    await waitFor(() => expect(putBody).toBeTruthy());
    expect((putBody as { expectedVersion: number }).expectedVersion).toBe(3);
    expect((putBody as { items: Array<{ id: string }> }).items[0].id).toBe('existing-1');
  });

  it('warns on an ambiguous title match instead of silently reusing a published ID', async () => {
    let putBody: unknown;
    install({
      classItems: [CLASS],
      plan: publishedPlan({
        items: [
          planItem({ id: 'quiz-a', title: 'Quiz review', kind: 'assessment', date: '2026-09-25' }),
          planItem({ id: 'quiz-b', title: 'Quiz review', kind: 'assessment', date: '2026-09-25' })
        ]
      }),
      onPut: (_classId, _week, body) => {
        putBody = body;
        return { item: publishedFromBody(body, 4), warnings: [] };
      }
    });
    vi.mocked(extractWeeklyPlan).mockReturnValue({
      items: [
        {
          id: 'fresh-quiz',
          kind: 'assessment',
          title: 'Quiz review',
          date: '2026-09-25',
          time: null,
          endTime: null,
          location: '',
          source: { label: 'Pasted page', excerpt: 'Quiz review Friday' },
          warnings: [],
          included: true
        }
      ],
      warnings: []
    });

    renderPanel();
    await chooseClass();
    await chooseWeek();
    await screen.findByText(/Current published plan/i);
    await addPastedPage('Quiz review Friday');
    await extractPasted();

    expect(await screen.findByText(/matches more than one published item/i)).toBeTruthy();
    const dialog = await openReview();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /I have reviewed/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish weekly plan' }));
    await waitFor(() => expect(putBody).toBeTruthy());
    expect((putBody as { items: Array<{ id: string }> }).items[0].id).toBe('fresh-quiz');
  });

  it('explains a no-result extraction, keeps the source page and allows a manual topic', async () => {
    let putBody: unknown;
    install({
      classItems: [CLASS],
      onPut: (_classId, _week, body) => {
        putBody = body;
        return { item: publishedFromBody(body, 1), warnings: [] };
      }
    });
    vi.mocked(extractWeeklyPlan).mockReturnValue({
      items: [],
      warnings: ['No due dates were found on this page.']
    });

    renderPanel();
    await chooseClass();
    await chooseWeek();
    await screen.findByText('No plan published for this week yet');
    await addPastedPage('A page with no due cues');
    await extractPasted();

    expect(await screen.findByText(/No weekly-plan items were found/i)).toBeTruthy();
    expect(screen.getByText(/No due dates were found on this page/i)).toBeTruthy();
    expect(screen.getByText(/Due Friday/)).toBeTruthy();
    expect(screen.getAllByText(/Pasted page 1/).length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText('Manual item type'), { target: { value: 'topic' } });
    fireEvent.change(screen.getByLabelText('Manual item title'), {
      target: { value: 'Review stations' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add manual item' }));

    const article = await screen.findByRole('article', { name: /Draft item: Review stations/ });
    expect(within(article).getByText(/Source excerpt · Manual entry/)).toBeTruthy();
    const dialog = await openReview();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /I have reviewed/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish weekly plan' }));
    await waitFor(() => expect(putBody).toBeTruthy());
    const item = (putBody as { items: Array<Record<string, unknown>> }).items[0];
    expect(item).toMatchObject({
      kind: 'topic',
      title: 'Review stations',
      date: null,
      source: { label: 'Manual entry', excerpt: '' }
    });
  });

  it('clears local source and draft state when the signed-in account changes', async () => {
    install({ classItems: [CLASS] });
    vi.mocked(extractWeeklyPlan).mockReturnValue({
      items: [
        {
          id: 'a1',
          kind: 'assignment',
          title: 'Read chapter 3',
          date: '2026-09-22',
          time: null,
          endTime: null,
          location: '',
          source: { label: 'Pasted page 1', excerpt: 'PRIVATE SOURCE EXCERPT' },
          warnings: [],
          included: true
        }
      ],
      warnings: []
    });
    const { rerender } = render(<WeeklyPlanPanel user={teacher} />);
    await chooseClass();
    await chooseWeek();
    await screen.findByText('No plan published for this week yet');
    await addPastedPage('PRIVATE SOURCE EXCERPT');
    await extractPasted();
    expect(await screen.findByRole('article', { name: /Draft item: Read chapter 3/ })).toBeTruthy();

    rerender(<WeeklyPlanPanel user={{ ...teacher, id: 't2', displayName: 'Other Teacher' }} />);
    await waitFor(() => expect(screen.queryByRole('article')).toBeNull());
    expect(screen.queryByText(/PRIVATE SOURCE EXCERPT/)).toBeNull();
    expect(screen.queryByText('Pasted page 1')).toBeNull();
  });

  it('shows a version conflict without a false success and keeps the draft', async () => {
    install({
      classItems: [CLASS],
      plan: publishedPlan({ version: 2 }),
      onPut: () => {
        throw new Error('This weekly plan was published again from another session. Reload and review the newer version.');
      }
    });
    vi.mocked(extractWeeklyPlan).mockReturnValue({
      items: [
        {
          id: 'existing-1',
          kind: 'assignment',
          title: 'Read chapter 3',
          date: '2026-09-23',
          time: null,
          endTime: null,
          location: '',
          source: { label: 'Pasted page', excerpt: 'Due Wednesday' },
          warnings: [],
          included: true
        }
      ],
      warnings: []
    });

    renderPanel();
    await chooseClass();
    await chooseWeek();
    await screen.findByText(/Current published plan/i);
    await addPastedPage('Due Wednesday');
    await extractPasted();
    const dialog = await openReview();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /I have reviewed/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish weekly plan' }));

    expect(await within(dialog).findByText(/newer version/i)).toBeTruthy();
    expect(screen.queryByText(/Published version/i)).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('article', { name: /Draft item: Read chapter 3/ })).toBeTruthy();
  });
});

describe('student weekly plan view', () => {
  const studentPlan = publishedPlan({
    version: 2,
    publishedAt: '2026-09-21T20:00:00.000Z',
    items: [
      planItem({
        id: 'a1',
        kind: 'assignment',
        title: 'Read chapter 3',
        date: '2026-09-22',
        assignmentId: 'assignment-1',
        source: { label: 'Private weekly page', excerpt: 'PRIVATE SOURCE EXCERPT' }
      }),
      planItem({
        id: 'q1',
        kind: 'assessment',
        title: 'Fractions quiz',
        date: '2026-09-25',
        source: { label: 'Private weekly page', excerpt: 'PRIVATE SOURCE EXCERPT' }
      }),
      planItem({
        id: 'h1',
        kind: 'extra-help',
        title: 'Algebra help',
        date: '2026-09-24',
        time: '15:30',
        endTime: '16:15',
        location: 'Room 204',
        extraHelpId: 'help-1',
        source: { label: 'Private weekly page', excerpt: 'PRIVATE SOURCE EXCERPT' }
      }),
      planItem({
        id: 't1',
        kind: 'topic',
        title: 'Fraction operations',
        date: null,
        source: { label: 'Private weekly page', excerpt: 'PRIVATE SOURCE EXCERPT' }
      })
    ]
  });

  it('shows published deadlines, assessments, topics and extra help without teacher source excerpts', async () => {
    install({
      classItems: [CLASS],
      plan: studentPlan,
      summaries: [{ classId: 'c1', classTitle: 'Algebra I', weekStart: WEEK, version: 2, publishedAt: '2026-09-21T20:00:00.000Z', itemCount: 4 }]
    });
    const onNavigate = vi.fn();
    renderPanel(student, onNavigate);

    expect(await screen.findByText('Read chapter 3')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Due from this plan' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Announced assessments' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Extra help' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Lesson topics' })).toBeTruthy();
    expect(screen.getAllByText(/version 2/i).length).toBeGreaterThan(0);
    expect(screen.queryByText('PRIVATE SOURCE EXCERPT')).toBeNull();
    expect(screen.queryByText(/Private weekly page/)).toBeNull();
    expect(screen.getByText(/source of truth/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Open Assignments for Read chapter 3' }));
    expect(onNavigate).toHaveBeenCalledWith('homework');
    fireEvent.click(screen.getByRole('button', { name: 'Open Extra help for Algebra help' }));
    expect(onNavigate).toHaveBeenCalledWith('extra-help');
  });

  it('shows an honest empty state for a week with no published plan and keeps history links', async () => {
    install({
      classItems: [CLASS],
      plan: (classId: string, weekStart: string) => (weekStart === WEEK ? null : publishedPlan({ weekStart, version: 1 })),
      summaries: [
        { classId: 'c1', classTitle: 'Algebra I', weekStart: '2026-09-14', version: 1, publishedAt: '2026-09-13T20:00:00.000Z', itemCount: 1 }
      ]
    });
    renderPanel(student);
    await chooseWeek(WEEK);

    expect(await screen.findByText('No weekly plan published for this week')).toBeTruthy();
    expect(screen.getByText(/Earlier weeks remain available in history/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Sep 14/ }));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/classes/c1/weekly-plans/2026-09-14'));
  });
});

describe('permissions', () => {
  it('does not expose weekly plans to parents or administrators', async () => {
    renderPanel({ ...teacher, role: 'parent', id: 'p1' });
    expect(await screen.findByText(/Weekly plan is for approved students and the teachers who own their classes/i)).toBeTruthy();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows a class-loading permission error with a real retry action', async () => {
    vi.mocked(api).mockRejectedValue(new Error('Verified teacher access required.'));
    renderPanel();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Verified teacher access required.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.queryByLabelText('Class', { exact: true })).toBeNull();
  });

  it('shows a plan error instead of a fake published plan when the server denies or fails', async () => {
    install({ classItems: [CLASS] });
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path === '/classes') return { items: [CLASS] } as never;
      if (path === '/weekly-plans') return { items: [] } as never;
      throw new Error("You do not have access to this class's weekly plan.");
    });
    renderPanel();
    await chooseClass();
    await chooseWeek();
    expect(await screen.findByText("You do not have access to this class's weekly plan.")).toBeTruthy();
    expect(screen.queryByText('No plan published for this week yet')).toBeNull();
  });
});
