import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExtraHelpPanel } from './ExtraHelpPanel';
import { api } from './api';
import type { Viewer } from './api';

vi.mock('./api', () => ({ api: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const student: Viewer = {
  id: 'student-1', username: 'studentfixture', displayName: 'Study Pal',
  role: 'student', campus: 'rdhs', verified: true, leaderboardOptIn: false
};
const teacher: Viewer = {
  id: 'teacher-1', username: 'teacherfixture', displayName: 'Ms. Rivera',
  role: 'teacher', campus: 'rdhs', verified: true, leaderboardOptIn: false
};

const baseSession = {
  id: 's1',
  classId: 'c1',
  classTitle: 'Algebra I',
  teacher: { id: 'teacher-1', displayName: 'Ms. Rivera' },
  title: 'Algebra review',
  date: '2099-04-10',
  startTime: '15:30',
  endTime: '16:15',
  startsAt: '2099-04-10T19:30:00.000Z',
  endsAt: '2099-04-10T20:15:00.000Z',
  timeZone: 'America/New_York',
  location: 'Room 204',
  note: 'Bring your practice problems.',
  status: 'scheduled' as const,
  version: 1,
  myRsvp: false
};

const baseMain = {
  items: [baseSession],
  follows: [{ classId: 'c1', following: false }],
  preferences: { reminders: false, rsvpUpdates: false },
  notice: ''
};

type Handler = (body?: unknown, method?: string) => unknown;

function installRoutes(routes: Record<string, Handler>) {
  vi.mocked(api).mockImplementation((async (path: string, body?: unknown, method?: string) => {
    const verb = method ?? (body === undefined ? 'GET' : 'POST');
    const handler = routes[`${verb} ${path}`] ?? routes[path];
    if (!handler) throw new Error(`Unexpected API call: ${verb} ${path}`);
    return await handler(body, verb);
  }) as never);
}

function installWith(overrides: Record<string, Handler>) {
  installRoutes({
    'GET /extra-help': () => baseMain,
    'GET /extra-help/notifications': () => ({ items: [] }),
    'GET /push/config': () => ({ configured: false }),
    ...overrides
  });
}

describe('student Extra help', () => {
  it('refreshes in-app reminders while the page is open and stops after unmount', async () => {
    vi.useFakeTimers();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    let reads = 0;
    installWith({ 'GET /extra-help/notifications': () => ({items: ++reads > 1 ? [{
      id:'new-reminder',sessionId:'s1',classId:'c1',kind:'reminder',title:'Extra help starts soon',
      text:'Open the session for details.',createdAt:'2099-04-10T19:05:00Z',expiresAt:'2099-04-10T19:30:00Z'
    }] : []}) });
    const view = render(<ExtraHelpPanel user={student} />);
    await act(async () => {});
    expect(screen.queryByText('Extra help starts soon')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(screen.getByText('Extra help starts soon')).toBeInTheDocument();
    view.unmount();
    const lastReads = reads;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(reads).toBe(lastReads);
  });

  it('keeps following updates separate from a persisted RSVP response', async () => {
    let releaseRsvp: ((value: unknown) => void) | null = null;
    installWith({
      'POST /classes/c1/extra-help-follow': (body) => ({
        item: { classId: 'c1', following: (body as { following: boolean }).following }
      }),
      'POST /extra-help/s1/rsvp': (body) => new Promise((resolve) => {
        releaseRsvp = () => resolve({
          item: { ...baseSession, myRsvp: (body as { attending: boolean }).attending },
          attending: (body as { attending: boolean }).attending
        });
      })
    });
    render(<ExtraHelpPanel user={student} />);
    await screen.findByRole('heading', { name: 'Algebra review' });

    const follow = screen.getByRole('checkbox', { name: 'Follow updates for Algebra I' });
    expect(follow).not.toBeChecked();
    fireEvent.click(follow);
    await waitFor(() => expect(api).toHaveBeenCalledWith(
      '/classes/c1/extra-help-follow', { following: true }, 'POST'
    ));
    expect(await screen.findByText(/Following updates for Algebra I\./)).toBeInTheDocument();
    expect(screen.queryByText(/You plan to attend\./)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'RSVP to attend Algebra review' }));
    expect(screen.getByText('Saving…')).toBeInTheDocument();
    expect(screen.queryByText(/You plan to attend\./)).toBeNull();

    await act(async () => { releaseRsvp?.(null); });
    expect(await screen.findByText(
      'RSVP saved for Algebra review. You plan to attend; this is not attendance or a reserved place.'
    )).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel RSVP for Algebra review' })).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith('/extra-help/s1/rsvp', { attending: true }, 'POST');
    expect(screen.queryByText('Alex Student')).toBeNull();
  });

  it('shows changes and cancellations, saves reminder preferences, and is honest about delivery', async () => {
    const cancelled = {
      ...baseSession,
      id: 's2',
      title: 'Cancelled review',
      status: 'cancelled' as const,
      myRsvp: false
    };
    installWith({
      'GET /extra-help': () => ({
        ...baseMain,
        items: [baseSession, cancelled],
        notice: 'Sessions come only from classes you are approved to see.'
      }),
      'GET /extra-help/notifications': () => ({
        items: [
          {
            id: 'n1', sessionId: 's1', classId: 'c1', kind: 'changed',
            title: 'Time changed', text: 'Algebra review now starts at 3:30 PM.',
            createdAt: '2099-04-01T12:00:00.000Z', expiresAt: '2099-04-11T00:00:00.000Z'
          },
          {
            id: 'n2', sessionId: 's2', classId: 'c1', kind: 'cancelled',
            title: 'Session cancelled', text: 'Cancelled review will not meet.',
            createdAt: '2099-04-02T12:00:00.000Z', expiresAt: '2099-04-11T00:00:00.000Z'
          }
        ]
      }),
      'PATCH /extra-help/preferences': (body) => ({
        item: {
          reminders: (body as { reminders: boolean }).reminders,
          rsvpUpdates: (body as { rsvpUpdates: boolean }).rsvpUpdates
        }
      })
    });
    render(<ExtraHelpPanel user={student} />);
    await screen.findByRole('heading', { name: 'Algebra review' });

    expect(screen.getByText('Algebra review now starts at 3:30 PM.')).toBeInTheDocument();
    expect(screen.getByText('Cancelled review will not meet.')).toBeInTheDocument();
    expect(screen.getAllByText('Session cancelled').length).toBeGreaterThan(0);
    expect(screen.getByText('Recent cancellations')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /RSVP to attend/ })).toHaveLength(1);
    expect(screen.queryByRole('checkbox', { name: /RSVP updates/i })).toBeNull();
    expect(screen.getByText(/Browser delivery:.*not configured/s)).toBeInTheDocument();
    expect(screen.getByText(/Updates appear here; no email is sent/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: /Remind me about sessions I RSVP’d to/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save preferences' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith(
      '/extra-help/preferences', { reminders: true, rsvpUpdates: false }, 'PATCH'
    ));
    expect(await screen.findByText(/Extra-help preferences saved/)).toBeInTheDocument();
  });

  it('describes configured browser delivery without claiming a delivered notification', async () => {
    installWith({ 'GET /push/config': () => ({ configured: true }) });
    render(<ExtraHelpPanel user={student} />);
    await screen.findByRole('heading', { name: 'Algebra review' });
    expect(screen.getByText(/Browser delivery:.*may be available/s)).toBeInTheDocument();
    expect(screen.getByText(/On iPhone, delivery also requires installing StuddyBuddy on the Home Screen/)).toBeInTheDocument();
    expect(screen.getByText(/real delivery can still fail/)).toBeInTheDocument();
    expect(screen.queryByText(/notification was delivered/i)).toBeNull();
  });

  it('removes hidden content after a withdrawal reports lost read access', async () => {
    installWith({
      'GET /extra-help': () => ({ ...baseMain, items: [{ ...baseSession, myRsvp: true }] }),
      'GET /extra-help/notifications': () => ({
        items: [{
          id: 'n1', sessionId: 's1', classId: 'c1', kind: 'reminder',
          title: 'Extra help soon', text: 'Algebra review starts in 30 minutes.',
          createdAt: '2099-04-10T19:00:00.000Z', expiresAt: '2099-04-10T19:30:00.000Z'
        }]
      }),
      'POST /extra-help/s1/rsvp': () => ({ item: null, attending: false })
    });
    render(<ExtraHelpPanel user={student} />);
    await screen.findByRole('heading', { name: 'Algebra review' });
    expect(screen.getByText('Extra help soon')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel RSVP for Algebra review' }));
    expect(await screen.findByText(/this class is no longer available to you/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Algebra review' })).toBeNull();
    expect(screen.queryByText('Extra help soon')).toBeNull();
    expect(screen.getByText(/Future sessions and notices are hidden/)).toBeInTheDocument();
  });

  it('shows a permission error without retaining old sessions or notices', async () => {
    installWith({
      'GET /extra-help': () => { throw new Error('Only currently approved students in that class can see these sessions.'); },
      'GET /extra-help/notifications': () => ({
        items: [{
          id: 'old', sessionId: 's9', classId: 'c9', kind: 'published',
          title: 'Old notice', text: 'This must not remain visible.',
          createdAt: '2099-04-01T12:00:00.000Z', expiresAt: '2099-04-11T00:00:00.000Z'
        }]
      })
    });
    render(<ExtraHelpPanel user={student} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Only currently approved students in that class can see these sessions.'
    );
    expect(screen.queryByText('Old notice')).toBeNull();
    expect(screen.queryByText('This must not remain visible.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('ignores a previous account response after the user changes', async () => {
    let releaseFirst: ((value: unknown) => void) | null = null;
    let mainCalls = 0;
    vi.mocked(api).mockImplementation((async (path: string) => {
      if (path === '/extra-help') {
        mainCalls += 1;
        if (mainCalls === 1) {
          return await new Promise((resolve) => { releaseFirst = resolve; });
        }
        return {
          items: [], follows: [], preferences: { reminders: false, rsvpUpdates: false }, notice: ''
        };
      }
      if (path === '/extra-help/notifications') return { items: [] };
      if (path === '/push/config') return { configured: false };
      throw new Error(`Unexpected API call: ${path}`);
    }) as never);

    const view = render(<ExtraHelpPanel user={student} />);
    expect(await screen.findByText('Loading extra help…')).toBeInTheDocument();
    await waitFor(() => expect(releaseFirst).toBeTypeOf('function'));

    view.rerender(<ExtraHelpPanel user={{ ...student, id: 'student-2', displayName: 'Other Student' }} />);
    expect(await screen.findByText(
      'No upcoming extra-help sessions are available from your approved classes yet.'
    )).toBeInTheDocument();

    await act(async () => {
      releaseFirst?.({ ...baseMain, items: [{ ...baseSession, title: 'Secret old session' }] });
      await Promise.resolve();
    });
    expect(screen.queryByText('Secret old session')).toBeNull();
    expect(mainCalls).toBe(2);
  });
});

describe('teacher Extra help', () => {
  it('requires an explicit confirmation before publishing exact Eastern-time fields', async () => {
    const published = {
      ...baseSession,
      id: 's3',
      title: 'Unit 4 help',
      date: '2099-05-01',
      startTime: '15:30',
      endTime: '16:15',
      location: 'Room 204',
      note: 'Bring questions.',
      version: 1,
      attendeeCount: 0
    };
    installWith({
      'GET /extra-help': () => ({
        items: [], follows: [], preferences: { reminders: false, rsvpUpdates: false }, notice: ''
      }),
      'GET /classes': () => ({
        items: [
          { id: 'c1', title: 'Algebra I' },
          { id: 'c2', title: 'Geometry' }
        ]
      }),
      'POST /classes/c1/extra-help': () => ({ item: published })
    });
    render(<ExtraHelpPanel user={teacher} />);
    await screen.findByRole('heading', { name: 'Your class' });
    fireEvent.change(screen.getByLabelText('Class you own'), { target: { value: 'c1' } });

    expect(screen.getByLabelText('Date')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('Session title'), { target: { value: 'Unit 4 help' } });
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2099-05-01' } });
    fireEvent.change(screen.getByLabelText('Start time (Eastern)'), { target: { value: '15:30' } });
    fireEvent.change(screen.getByLabelText('End time (Eastern)'), { target: { value: '16:15' } });
    fireEvent.change(screen.getByLabelText('Location (optional)'), { target: { value: 'Room 204' } });
    fireEvent.change(screen.getByLabelText('Note for students (optional)'), { target: { value: 'Bring questions.' } });

    fireEvent.click(screen.getByRole('button', { name: 'Review & publish' }));
    const dialog = screen.getByRole('dialog', { name: 'Publish this extra-help session?' });
    expect(within(dialog).getByText('Algebra I')).toBeInTheDocument();
    expect(within(dialog).getAllByText('America/New_York (Eastern)').length).toBeGreaterThan(0);
    expect(vi.mocked(api).mock.calls.some(([path]) => path === '/classes/c1/extra-help')).toBe(false);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish session' }));
    expect(await screen.findByText(/Session published for Algebra I/)).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith(
      '/classes/c1/extra-help',
      {
        title: 'Unit 4 help',
        date: '2099-05-01',
        startTime: '15:30',
        endTime: '16:15',
        location: 'Room 204',
        note: 'Bring questions.'
      },
      'POST'
    );
    expect(screen.getByLabelText('Date')).toHaveValue('');
  });

  it('loads the owner-only RSVP list, then edits and cancels with expected versions', async () => {
    const existing = { ...baseSession, version: 3, attendeeCount: 1, myRsvp: false };
    const edited = { ...existing, version: 4, startTime: '16:00', attendeeCount: 1 };
    const cancelled = { ...edited, version: 5, status: 'cancelled' as const };
    installWith({
      'GET /extra-help': () => ({
        items: [existing], follows: [], preferences: { reminders: false, rsvpUpdates: false }, notice: ''
      }),
      'GET /classes': () => ({ items: [{ id: 'c1', title: 'Algebra I' }] }),
      'GET /extra-help/s1/attendees': () => ({
        items: [{ id: 'st1', displayName: 'Alex Student' }], count: 1
      }),
      'PATCH /extra-help/s1': () => ({ item: edited }),
      'POST /extra-help/s1/cancel': () => ({ item: cancelled })
    });
    render(<ExtraHelpPanel user={teacher} />);
    await screen.findByRole('heading', { name: 'Your class' });
    fireEvent.change(screen.getByLabelText('Class you own'), { target: { value: 'c1' } });
    await screen.findByRole('heading', { name: 'Algebra review' });
    expect(screen.queryByText('Alex Student')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'View RSVP list for Algebra review' }));
    expect(await screen.findByText('Alex Student')).toBeInTheDocument();
    expect(screen.getByText(/Planning to attend — RSVP is not attendance/)).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith('/extra-help/s1/attendees');

    fireEvent.click(screen.getByRole('button', { name: 'Edit Algebra review' }));
    expect(screen.getByLabelText('Session title')).toHaveValue('Algebra review');
    fireEvent.change(screen.getByLabelText('Start time (Eastern)'), { target: { value: '16:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
    const editDialog = screen.getByRole('dialog', { name: 'Save changes to this session?' });
    fireEvent.click(within(editDialog).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Changes saved as a new session version/)).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith(
      '/extra-help/s1',
      {
        expectedVersion: 3,
        title: 'Algebra review',
        date: '2099-04-10',
        startTime: '16:00',
        endTime: '16:15',
        location: 'Room 204',
        note: 'Bring your practice problems.'
      },
      'PATCH'
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cancel Algebra review' }));
    const cancelDialog = screen.getByRole('dialog', { name: 'Cancel this extra-help session?' });
    fireEvent.click(within(cancelDialog).getByRole('button', { name: 'Cancel session' }));
    expect(await screen.findByText(/Session cancelled\. It is not an attendance record/)).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith(
      '/extra-help/s1/cancel', { expectedVersion: 4 }, 'POST'
    );
    expect(screen.queryByRole('button', { name: 'Edit Algebra review' })).toBeNull();
  });

  it('keeps the edit dialog open and explains a version conflict', async () => {
    installWith({
      'GET /extra-help': () => ({
        items: [{ ...baseSession, version: 7 }],
        follows: [], preferences: { reminders: false, rsvpUpdates: false }, notice: ''
      }),
      'GET /classes': () => ({ items: [{ id: 'c1', title: 'Algebra I' }] }),
      'PATCH /extra-help/s1': () => {
        throw new Error('This session changed. Reload before saving.');
      }
    });
    render(<ExtraHelpPanel user={teacher} />);
    await screen.findByRole('heading', { name: 'Your class' });
    fireEvent.change(screen.getByLabelText('Class you own'), { target: { value: 'c1' } });
    await screen.findByRole('heading', { name: 'Algebra review' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit Algebra review' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
    const dialog = screen.getByRole('dialog', { name: 'Save changes to this session?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByText('This session changed. Reload before saving.')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Save changes to this session?' })).toBeInTheDocument();
  });

  it('saves teacher RSVP updates and reminders as separate boolean choices', async () => {
    installWith({
      'GET /classes': () => ({ items: [{ id: 'c1', title: 'Algebra I' }] }),
      'PATCH /extra-help/preferences': (body) => ({
        item: {
          reminders: (body as { reminders: boolean }).reminders,
          rsvpUpdates: (body as { rsvpUpdates: boolean }).rsvpUpdates
        }
      })
    });
    render(<ExtraHelpPanel user={teacher} />);
    await screen.findByText(/Tell me when students RSVP or withdraw/);
    fireEvent.click(screen.getByRole('checkbox', { name: /Tell me when students RSVP or withdraw/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save preferences' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith(
      '/extra-help/preferences', { reminders: false, rsvpUpdates: true }, 'PATCH'
    ));
    expect(await screen.findByText(/Extra-help preferences saved/)).toBeInTheDocument();
  });
});
