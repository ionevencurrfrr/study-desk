import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { api } from './api';
import type { Viewer } from './api';
import { ClassroomsPanel } from './ClassroomsPanel';

vi.mock('./api', () => ({ api: vi.fn() }));
const mockApi = vi.mocked(api);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const teacher: Viewer = {
  id: 't1', username: 'ms.rivera', displayName: 'Ms. Rivera', role: 'teacher',
  campus: 'rdhs', verified: true, leaderboardOptIn: false
};
const student: Viewer = {
  id: 's1', username: 'ana.lee', displayName: 'Ana Lee', role: 'student',
  campus: 'rdhs', verified: true, leaderboardOptIn: false
};

function classroom(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1', campus: 'rdhs', title: 'Algebra I', subject: 'Math', period: 'Period 2',
    term: '2026-2027', teacher: { id: 't1', displayName: 'Ms. Rivera' },
    schedule: [{ days: [1, 3], start: '09:00', end: '10:00' }],
    timeZone: 'America/New_York', exceptions: [], archived: false,
    createdAt: '2026-12-01T12:00:00.000Z',
    code: 'ABCD2345', codeEnabled: true, pendingCount: 1, approvedCount: 1,
    ...overrides
  };
}

function roster(overrides: Record<string, unknown> = {}) {
  return {
    pending: [{ userId: 's2', displayName: 'Sam R', verified: false, status: 'pending', joinedAt: '2026-12-02T12:00:00.000Z', decidedAt: null }],
    approved: [{ userId: 's1', displayName: 'Ana Lee', verified: true, status: 'approved', joinedAt: '2026-12-01T12:00:00.000Z', decidedAt: '2026-12-01T12:00:00.000Z' }],
    removed: [],
    counts: { pending: 1, approved: 1, removed: 0 },
    ...overrides
  };
}

type Handler = (path: string, body?: unknown, method?: string) => unknown;

function mockRoutes(handler: Handler) {
  mockApi.mockImplementation(((path: string, body?: unknown, method = 'GET') =>
    Promise.resolve().then(() => handler(path, body, method))) as typeof api);
}

describe('ClassroomsPanel', () => {
  it('shows a teacher’s own section and join code while keeping the student response code-free', async () => {
    mockRoutes((path) => {
      if (path === '/classes') return { items: [classroom()] };
      return { items: [] };
    });

    const { unmount } = render(<ClassroomsPanel user={teacher} />);
    expect(await screen.findByRole('heading', { name: 'Algebra I' })).toBeInTheDocument();
    expect(screen.getAllByText(/ABCD2345/).length).toBeGreaterThan(0);
    expect(screen.getByText('1 pending')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create section' })).toBeInTheDocument();
    unmount();

    mockRoutes((path) => {
      if (path === '/classes') return { items: [classroom({ code: undefined, codeEnabled: undefined, pendingCount: 0, approvedCount: 1, membershipStatus: 'pending' })] };
      return { items: [] };
    });
    render(<ClassroomsPanel user={student} />);
    expect(await screen.findByRole('heading', { name: 'Algebra I' })).toBeInTheDocument();
    expect(screen.getByText('Approval pending')).toBeInTheDocument();
    expect(screen.getByText('Waiting for teacher approval')).toBeInTheDocument();
    expect(screen.queryByText(/ABCD2345/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open class' })).not.toBeInTheDocument();
  });

  it('shows genuinely empty and error states instead of demo activity', async () => {
    mockRoutes(() => ({ items: [] }));
    const { unmount } = render(<ClassroomsPanel user={teacher} />);
    expect(await screen.findByText('You have not created a section yet.')).toBeInTheDocument();
    unmount();

    mockRoutes(() => { throw new Error('The community server could not be reached.'); });
    render(<ClassroomsPanel user={student} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The community server could not be reached.');
  });

  it('creates a section through the API and shows its one-time teacher-visible code', async () => {
    mockRoutes((path, _body, method) => {
      if (path === '/classes' && method === 'GET') return { items: [] };
      if (path === '/classes' && method === 'POST') return { item: classroom({ id: 'c-new', title: 'Biology', subject: 'Science', period: 'Period 4', term: 'Spring 2027' }) };
      if (path === '/classes/c-new') return { item: classroom({ id: 'c-new', title: 'Biology', subject: 'Science', period: 'Period 4', term: 'Spring 2027' }) };
      if (path === '/classes/c-new/roster') return { items: roster({ pending: [], approved: [], counts: { pending: 0, approved: 0, removed: 0 } }) };
      if (path === '/classes/c-new/posts') return { items: [] };
      if (path === '/classes/c-new/reports') return { items: [] };
      return { items: [] };
    });

    render(<ClassroomsPanel user={teacher} />);
    await screen.findByText('You have not created a section yet.');
    fireEvent.change(screen.getByLabelText('Class title'), { target: { value: 'Biology' } });
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Science' } });
    fireEvent.change(screen.getByLabelText('Period or block'), { target: { value: 'Period 4' } });
    fireEvent.change(screen.getByLabelText('Term'), { target: { value: 'Spring 2027' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create section' }));

    await waitFor(() => expect(mockApi).toHaveBeenCalledWith('/classes', expect.objectContaining({
      title: 'Biology', subject: 'Science', period: 'Period 4', term: 'Spring 2027',
      schedule: [{ days: [1, 2, 3, 4, 5], start: '09:00', end: '10:00' }]
    }), 'POST'));
    expect(await screen.findByText(/Join code ABCD2345/)).toBeInTheDocument();
  });

  it('lets a student preview a code and request enrollment through real API calls', async () => {
    mockRoutes((path, _body, method) => {
      if (path === '/classes' && method === 'GET') return { items: [] };
      if (path === '/classes/preview') return {
        item: { id: 'c1', campus: 'rdhs', title: 'Algebra I', subject: 'Math', period: 'Period 2', term: '2026-2027', teacher: { id: 't1', displayName: 'Ms. Rivera' }, membershipStatus: null }
      };
      if (path === '/classes/join') return { item: { classId: 'c1', className: 'Algebra I', status: 'pending' } };
      return { items: [] };
    });

    render(<ClassroomsPanel user={student} />);
    await screen.findByText('No classes yet. Join one with a teacher-provided code.');
    fireEvent.change(screen.getByLabelText('Class code'), { target: { value: 'abcd 2345' } });
    fireEvent.click(screen.getByRole('button', { name: 'Look up code' }));

    expect(await screen.findByRole('heading', { name: 'Algebra I' })).toBeInTheDocument();
    expect(screen.getByText(/Teacher: Ms. Rivera/)).toBeInTheDocument();
    expect(screen.queryByText(/ABCD2345/)).not.toBeInTheDocument();
    expect(mockApi).toHaveBeenCalledWith('/classes/preview', { code: 'abcd 2345' }, 'POST');

    fireEvent.click(screen.getByRole('button', { name: 'Request to join' }));
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith('/classes/join', { code: 'abcd 2345' }, 'POST'));
    expect(await screen.findByText(/Join request sent/)).toBeInTheDocument();
  });

  it('approves a pending student and rotates the join code from the teacher view', async () => {
    let pending = true;
    mockRoutes((path, _body, method) => {
      if (path === '/classes') return { items: [classroom()] };
      if (path === '/classes/c1') return { item: classroom() };
      if (path === '/classes/c1/roster') return {
        items: roster({
          pending: pending ? roster().pending : [],
          approved: pending
            ? roster().approved
            : [...roster().approved, { userId: 's2', displayName: 'Sam R', verified: true, status: 'approved', joinedAt: '2026-12-02T12:00:00.000Z', decidedAt: null }],
          counts: { pending: pending ? 1 : 0, approved: pending ? 1 : 2, removed: 0 }
        })
      };
      if (path === '/classes/c1/posts') return { items: [] };
      if (path === '/classes/c1/reports') return { items: [] };
      if (path === '/classes/c1/memberships/s2' && method === 'PATCH') { pending = false; return { item: { classId: 'c1', userId: 's2', status: 'approved', verified: true } }; }
      if (path === '/classes/c1/code/rotate' && method === 'POST') return { item: { id: 'c1', code: 'WXYZ6789', codeEnabled: true } };
      return { items: [] };
    });

    render(<ClassroomsPanel user={teacher} />);
    await screen.findByRole('heading', { name: 'Algebra I' });
    fireEvent.click(screen.getByRole('button', { name: 'Manage section' }));
    const approve = await screen.findByRole('button', { name: 'Approve Sam R' });
    fireEvent.click(approve);
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith('/classes/c1/memberships/s2', { status: 'approved' }, 'PATCH'));
    expect(await screen.findByText(/Sam R is enrolled and verified/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Rotate code' }));
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith('/classes/c1/code/rotate', {}, 'POST'));
    expect(await screen.findByText(/New join code: WXYZ6789/)).toBeInTheDocument();
  });

  it('posts a teacher announcement and reports a classmate’s discussion', async () => {
    mockRoutes((path, _body, method) => {
      if (path === '/classes') return { items: [classroom({ membershipStatus: 'approved' })] };
      if (path === '/classes/c1') return { item: classroom({ membershipStatus: 'approved' }) };
      if (path === '/classes/c1/roster') return { items: roster() };
      if (path === '/classes/c1/posts' && method === 'GET') return {
        items: [{
          id: 'p1', classId: 'c1', kind: 'discussion', title: '', body: 'What is on the quiz?',
          author: { id: 's2', displayName: 'Sam R', role: 'student' }, isOwn: false, canDelete: false,
          reportedByMe: false, createdAt: '2026-12-03T12:00:00.000Z'
        }]
      };
      if (path === '/classes/c1/reports') return { items: [] };
      if (path === '/classes/c1/posts' && method === 'POST') return {
        item: { id: 'p2', classId: 'c1', kind: 'announcement', title: 'Quiz Friday', body: 'Chapters 3–4', author: { id: 't1', displayName: 'Ms. Rivera', role: 'teacher' }, isOwn: true, canDelete: true, reportedByMe: false, createdAt: '2026-12-04T12:00:00.000Z' }
      };
      if (path === '/classes/c1/posts/p1/report') return { item: { id: 'r1', classId: 'c1', postId: 'p1', status: 'open', createdAt: '2026-12-04T12:00:00.000Z' } };
      return { items: [] };
    });

    const { unmount } = render(<ClassroomsPanel user={teacher} />);
    await screen.findByRole('heading', { name: 'Algebra I' });
    fireEvent.click(screen.getByRole('button', { name: 'Manage section' }));
    await screen.findByRole('heading', { name: 'Class posts' });
    fireEvent.change(screen.getByLabelText('Announcement title'), { target: { value: 'Quiz Friday' } });
    fireEvent.change(screen.getByLabelText('Announcement'), { target: { value: 'Chapters 3–4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post announcement' }));
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith('/classes/c1/posts', { kind: 'announcement', title: 'Quiz Friday', body: 'Chapters 3–4' }, 'POST'));

    unmount();
    render(<ClassroomsPanel user={student} />);
    await screen.findByRole('heading', { name: 'Algebra I' });
    fireEvent.click(screen.getByRole('button', { name: 'Open class' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Report post' }));
    fireEvent.change(screen.getByLabelText('What happened? (optional)'), { target: { value: 'This feels targeted.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith('/classes/c1/posts/p1/report', {
      reason: 'harassment', details: 'This feels targeted.'
    }, 'POST'));
    expect(await screen.findByText(/Report sent privately/)).toBeInTheDocument();
  });
});
