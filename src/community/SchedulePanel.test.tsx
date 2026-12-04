import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { api } from './api';
import type { Viewer } from './api';
import { SchedulePanel } from './SchedulePanel';

vi.mock('./api', () => ({ api: vi.fn() }));
const mockApi = vi.mocked(api);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const student: Viewer = {
  id: 's1', username: 'ana.lee', displayName: 'Ana Lee', role: 'student',
  campus: 'rdhs', verified: true, leaderboardOptIn: false
};
const parent: Viewer = { ...student, id: 'p1', username: 'parent.w', displayName: 'Parent W', role: 'parent' };
const admin: Viewer = { ...student, id: 'a1', username: 'admin', displayName: 'Admin', role: 'admin' };

function schedule(overrides: Record<string, unknown> = {}) {
  const now = {
    classId: 'c1', title: 'Algebra I', subject: 'Math', period: 'Period 2',
    teacher: { id: 't1', displayName: 'Ms. Rivera' },
    start: '09:00', end: '10:00', day: '2026-12-04', timeZone: 'America/New_York', status: 'now'
  };
  const next = {
    ...now, classId: 'c2', title: 'Biology', subject: 'Science', period: 'Period 4',
    start: '11:00', end: '12:00', status: 'upcoming'
  };
  return {
    asOf: '2026-12-04T14:30:00.000Z', timeZone: 'America/New_York', date: '2026-12-04',
    now, next, today: [now, next], ...overrides
  };
}

function mockSchedule(result: unknown) {
  mockApi.mockImplementation(((path: string) => {
    if (path === '/schedule') return Promise.resolve(result);
    return Promise.resolve({ items: [] });
  }) as typeof api);
}

describe('SchedulePanel', () => {
  it('renders Now and Next from the API with school-timezone context and no location claims', async () => {
    mockSchedule({ item: schedule() });
    render(<SchedulePanel user={student} />);

    expect(await screen.findByRole('heading', { name: 'Algebra I' })).toBeInTheDocument();
    expect(screen.getByText('Ends at 10:00 · America/New_York')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Biology' })).toBeInTheDocument();
    expect(screen.getByText('Today · 11:00–12:00')).toBeInTheDocument();
    expect(screen.getByText(/School time zone: America\/New_York/)).toBeInTheDocument();
    expect(screen.getByText(/not attendance, a location, or an official school calendar/i)).toBeInTheDocument();
    expect(screen.queryByText(/Room/)).not.toBeInTheDocument();
    expect(mockApi).toHaveBeenCalledWith('/schedule');
  });

  it('shows an honest empty schedule rather than guessing bell times', async () => {
    mockSchedule({
      item: {
        asOf: '2026-12-04T14:30:00.000Z', timeZone: 'America/New_York', date: '2026-12-04',
        now: null, next: null, today: []
      }
    });
    render(<SchedulePanel user={student} />);

    expect(await screen.findByRole('heading', { name: 'No class scheduled right now' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'No upcoming class configured' })).toBeInTheDocument();
    expect(screen.getByText(/does not guess an official bell schedule/i)).toBeInTheDocument();
  });

  it('surfaces a real error and retries on demand', async () => {
    let fail = true;
    mockApi.mockImplementation(((path: string) => {
      if (path !== '/schedule') return Promise.resolve({ items: [] });
      if (fail) return Promise.reject(new Error('The community server could not be reached.'));
      return Promise.resolve({ item: schedule() });
    }) as typeof api);

    render(<SchedulePanel user={student} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The community server could not be reached.');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('heading', { name: 'Algebra I' })).toBeInTheDocument();
    await waitFor(() => expect(mockApi.mock.calls.filter(([path]) => path === '/schedule')).toHaveLength(2));
  });

  it('does not request private schedules for parent or admin accounts', () => {
    const { unmount } = render(<SchedulePanel user={parent} />);
    expect(screen.getByText(/do not receive a general class schedule/i)).toBeInTheDocument();
    expect(mockApi).not.toHaveBeenCalled();
    unmount();

    render(<SchedulePanel user={admin} />);
    expect(screen.getByText(/Personal schedules are private/i)).toBeInTheDocument();
    expect(mockApi).not.toHaveBeenCalled();
  });
});
