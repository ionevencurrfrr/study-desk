import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { api } from './api';
import type { Viewer } from './api';
import { SchedulePanel } from './SchedulePanel';
import { ScheduleSetupProvider } from './ScheduleSetup';
import type { PersonalScheduleItem } from './schedule-extract';

vi.mock('./api', () => ({ api: vi.fn() }));
const mockApi = vi.mocked(api);

const student: Viewer = {
  id: 's1', username: 'ana.lee', displayName: 'Ana Lee', role: 'student',
  campus: 'rdhs', verified: true, leaderboardOptIn: false
};

const official = {
  asOf: '2026-12-04T14:30:00.000Z', timeZone: 'America/New_York', date: '2026-12-04',
  now: null, next: null, today: []
};

function saved(overrides: Partial<PersonalScheduleItem> = {}): PersonalScheduleItem {
  return {
    status: 'saved',
    slots: [
      { period: 2, title: 'Algebra I', teacher: 'Mr. Chen', room: '204' },
      { period: 5, title: 'Studio Art' }
    ],
    lunch: 'first',
    source: 'manual',
    updatedAt: '2026-12-04T15:00:00.000Z',
    ...overrides
  };
}

function mockPanelApi(personal: PersonalScheduleItem) {
  mockApi.mockImplementation((async (path: string) => {
    if (path === '/schedule') return { item: official };
    if (path === '/me/schedule') return { item: personal };
    return { items: [] };
  }) as typeof api);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('SchedulePanel personal classes', () => {
  it('labels saved personal classes as separate from official rotation timing and reopens the editor', async () => {
    mockPanelApi(saved());
    render(
      <ScheduleSetupProvider user={student}>
        <SchedulePanel user={student} />
      </ScheduleSetupProvider>
    );

    expect(await screen.findByRole('heading', { name: 'Your personal classes' })).toBeInTheDocument();
    expect(screen.getByText(/not connected to official rotation timing/i)).toBeInTheDocument();
    expect(screen.getByText(/Algebra I/)).toBeInTheDocument();
    expect(screen.getByText(/Studio Art/)).toBeInTheDocument();
    expect(screen.getByText(/no class scheduled right now/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit my classes' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByLabelText('Period 2 course title')).toHaveValue('Algebra I');
    expect(screen.getByLabelText('Period 2 room (optional)')).toHaveValue('204');
    expect(screen.getByLabelText('Lunch period')).toHaveValue('first');
  });

  it('keeps a permanent add option after the first prompt was skipped', async () => {
    mockPanelApi(saved({ status: 'skipped', slots: [], lunch: 'unknown', source: null, updatedAt: null }));
    render(
      <ScheduleSetupProvider user={student}>
        <SchedulePanel user={student} />
      </ScheduleSetupProvider>
    );

    expect(await screen.findByRole('button', { name: 'Add my classes' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add my classes' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByLabelText('Period 1 course title')).toHaveValue('');
  });

  it('does not add personal setup controls for a teacher', async () => {
    mockPanelApi(saved());
    const teacher = { ...student, id: 't1', role: 'teacher' as const };
    render(
      <ScheduleSetupProvider user={teacher}>
        <SchedulePanel user={teacher} />
      </ScheduleSetupProvider>
    );

    expect(await screen.findByRole('heading', { name: 'No class scheduled right now' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Your personal classes' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /my classes/i })).not.toBeInTheDocument();
    expect(mockApi).not.toHaveBeenCalledWith('/me/schedule');
  });
});
