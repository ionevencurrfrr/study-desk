import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { CommunityApp } from './CommunityApp';
import { SchedulePanel } from './SchedulePanel';
import { api } from './api';
import type { Viewer } from './api';

vi.mock('./api', () => ({ api: vi.fn(), setCsrfToken: vi.fn() }));
vi.mock('./NotificationSettings', () => ({
  NotificationSettings: () => <section aria-label="Notification settings">Notifications</section>
}));
const mockApi = vi.mocked(api);

const student: Viewer = {
  id: 's1', username: 'ana.lee', displayName: 'Ana Lee', role: 'student',
  campus: 'rdhs', verified: true, leaderboardOptIn: false
};
const parent: Viewer = { ...student, id: 'p1', username: 'parent.w', displayName: 'Parent W', role: 'parent' };
const teacher: Viewer = { ...student, id: 't1', username: 'teacher.w', displayName: 'Teacher W', role: 'teacher' };

const personalNew = { status: 'new', slots: [], lunch: 'unknown', source: null, updatedAt: null };
const official = { asOf: '2026-12-04T14:30:00.000Z', timeZone: 'America/New_York', date: '2026-12-04', now: null, next: null, today: [] };

function mockApp(user: Viewer) {
  mockApi.mockImplementation((async (path: string) => {
    if (path === '/config') return { registrationOpen: true };
    if (path === '/auth/me') return { user, csrfToken: 'fixture' };
    if (path === '/me/schedule') return { item: personalNew };
    if (path === '/schedule') return { item: official };
    return { items: [] };
  }) as typeof api);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('CommunityApp schedule setup entry', () => {
  it('shows a friendly, non-modal optional card to a signed-in student with a new schedule', async () => {
    mockApp(student);
    render(<CommunityApp panels={{ schedule: SchedulePanel }} />);

    expect(await screen.findByRole('heading', { name: 'Add your schedule' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload screenshot' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enter classes manually' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Do this later' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('never shows the first-login prompt to a parent', async () => {
    mockApp(parent);
    render(<CommunityApp panels={{ schedule: SchedulePanel }} />);

    expect(await screen.findByRole('heading', { name: 'A little help from home.' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Add your schedule' })).not.toBeInTheDocument();
    expect(mockApi).not.toHaveBeenCalledWith('/me/schedule');
  });

  it('never shows the first-login prompt to a teacher or admin', async () => {
    for (const user of [teacher, { ...teacher, id: 'a1', role: 'admin' as const }]) {
      mockApp(user);
      const view = render(<CommunityApp panels={{ schedule: SchedulePanel }} />);
      expect(await screen.findByRole('main')).toBeInTheDocument();
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.queryByRole('heading', { name: 'Add your schedule' })).not.toBeInTheDocument();
      expect(mockApi).not.toHaveBeenCalledWith('/me/schedule');
      view.unmount();
      vi.clearAllMocks();
    }
  });
});
