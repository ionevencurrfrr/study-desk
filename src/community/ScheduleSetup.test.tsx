import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Viewer } from './api';
import { api } from './api';
import { ocrImage } from '../import/ocr';
import { prepareScheduleImage } from './schedule-image';
import {
  ScheduleSetupCard,
  ScheduleSetupProvider
} from './ScheduleSetup';
import type { PersonalScheduleItem } from './schedule-extract';

vi.mock('./api', () => ({ api: vi.fn() }));
vi.mock('../import/ocr', () => ({ ocrImage: vi.fn() }));
vi.mock('./schedule-image', () => ({ prepareScheduleImage: vi.fn() }));

const mockApi = vi.mocked(api);
const mockOcr = vi.mocked(ocrImage);
const mockPrepare = vi.mocked(prepareScheduleImage);

const student: Viewer = {
  id: 's1', username: 'ana.lee', displayName: 'Ana Lee', role: 'student',
  campus: 'rdhs', verified: true, leaderboardOptIn: false
};
const otherStudent: Viewer = { ...student, id: 's2', username: 'ben.ortiz', displayName: 'Ben Ortiz' };

const NEW: PersonalScheduleItem = {
  status: 'new', slots: [], lunch: 'unknown', source: null, updatedAt: null
};

function item(overrides: Partial<PersonalScheduleItem> = {}): PersonalScheduleItem {
  return { ...NEW, ...overrides };
}

function mockScheduleApi(initial: PersonalScheduleItem = NEW) {
  let current = initial;
  mockApi.mockImplementation((async (path: string, body?: unknown, method?: string) => {
    if (path === '/me/schedule' && (!method || method === 'GET')) return { item: current };
    if (path === '/me/schedule/skip') {
      current = { ...current, status: 'skipped' };
      return { item: current };
    }
    if (path === '/me/schedule' && method === 'PUT') {
      const payload = body as { slots: unknown; lunch: string; source: string };
      current = {
        status: 'saved',
        slots: payload.slots as PersonalScheduleItem['slots'],
        lunch: payload.lunch as PersonalScheduleItem['lunch'],
        source: payload.source as PersonalScheduleItem['source'],
        updatedAt: '2026-12-04T15:00:00.000Z'
      };
      return { item: current };
    }
    return { items: [] };
  }) as typeof api);
}

const createObjectURL = vi.fn(() => 'blob:fictional-preview');
const revokeObjectURL = vi.fn();

beforeEach(() => {
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
  mockPrepare.mockResolvedValue({
    canvas: document.createElement('canvas'),
    width: 1400,
    height: 900,
    scaled: false
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function renderCard(user: Viewer = student) {
  return render(
    <ScheduleSetupProvider user={user}>
      <ScheduleSetupCard />
    </ScheduleSetupProvider>
  );
}

describe('ScheduleSetup first-login card', () => {
  it('offers an optional card rather than a blocking dialog for a new student', async () => {
    mockScheduleApi();
    renderCard();

    expect(await screen.findByRole('heading', { name: 'Add your schedule' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload screenshot' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enter classes manually' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Do this later' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText(/not connected to the school’s official rotation timing/i)).toBeInTheDocument();
    expect(mockApi).toHaveBeenCalledWith('/me/schedule');
  });

  it('persists Do this later through the skip endpoint and removes the prompt', async () => {
    mockScheduleApi();
    renderCard();
    await screen.findByRole('heading', { name: 'Add your schedule' });

    fireEvent.click(screen.getByRole('button', { name: 'Do this later' }));

    await waitFor(() => expect(mockApi).toHaveBeenCalledWith('/me/schedule/skip', {}, 'POST'));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Add your schedule' })).not.toBeInTheDocument());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('never fetches or shows the prompt for a parent, teacher or admin', async () => {
    for (const role of ['parent', 'teacher', 'admin'] as const) {
      const user = { ...student, id: `${role}-1`, role };
      const view = render(
        <ScheduleSetupProvider user={user}>
          <ScheduleSetupCard />
        </ScheduleSetupProvider>
      );
      expect(screen.queryByRole('heading', { name: 'Add your schedule' })).not.toBeInTheDocument();
      view.unmount();
    }
    expect(mockApi).not.toHaveBeenCalled();
  });
});

describe('ScheduleSetup manual review and save', () => {
  it('requires explicit confirmation, invalidates it on every edit and sends only confirmed fields', async () => {
    mockScheduleApi();
    renderCard();
    await screen.findByRole('heading', { name: 'Add your schedule' });

    fireEvent.click(screen.getByRole('button', { name: 'Enter classes manually' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Choose a schedule screenshot/i)).not.toBeInTheDocument();
    const title = screen.getByLabelText('Period 1 course title');
    const confirm = screen.getByRole('checkbox', { name: 'I checked these classes are correct.' });
    const save = screen.getByRole('button', { name: 'Save my classes' });

    expect(save).toBeDisabled();
    expect(mockPrepare).not.toHaveBeenCalled();
    expect(mockOcr).not.toHaveBeenCalled();
    fireEvent.change(title, { target: { value: 'Biology' } });
    expect(save).toBeDisabled();
    fireEvent.click(confirm);
    expect(confirm).toBeChecked();
    expect(save).toBeEnabled();

    fireEvent.change(title, { target: { value: 'Biology II' } });
    expect(confirm).not.toBeChecked();
    expect(save).toBeDisabled();

    fireEvent.click(confirm);
    fireEvent.click(save);

    await waitFor(() => expect(mockApi).toHaveBeenCalledWith('/me/schedule', {
      slots: [{ period: 1, title: 'Biology II' }],
      lunch: 'unknown',
      source: 'manual',
      reviewed: true
    }, 'PUT'));
    expect(await screen.findByRole('heading', { name: 'Classes saved' })).toBeInTheDocument();
    expect(screen.getByText(/not connected to official rotation timing/i)).toBeInTheDocument();
  });

  it('supports a partial manual list with optional fields, lunch and unused periods', async () => {
    mockScheduleApi();
    renderCard();
    await screen.findByRole('heading', { name: 'Add your schedule' });
    fireEvent.click(screen.getByRole('button', { name: 'Enter classes manually' }));

    fireEvent.change(screen.getByLabelText('Period 6 course title'), { target: { value: 'Chorus' } });
    fireEvent.change(screen.getByLabelText('Period 6 teacher (optional)'), { target: { value: 'Ms. Bell' } });
    fireEvent.change(screen.getByLabelText('Period 6 room (optional)'), { target: { value: 'Music 2' } });
    fireEvent.change(screen.getByLabelText('Lunch period'), { target: { value: 'second' } });
    expect(screen.getByLabelText('Period 3 course title')).toHaveValue('');
    expect(screen.getByLabelText('Period 7 course title')).toHaveValue('');
    fireEvent.click(screen.getByRole('checkbox', { name: 'I checked these classes are correct.' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save my classes' }));

    await waitFor(() => expect(mockApi).toHaveBeenCalledWith('/me/schedule', {
      slots: [{ period: 6, title: 'Chorus', teacher: 'Ms. Bell', room: 'Music 2' }],
      lunch: 'second',
      source: 'manual',
      reviewed: true
    }, 'PUT'));
  });

  it('saves an explicit no-current-classes claim as an empty reviewed list', async () => {
    mockScheduleApi();
    renderCard();
    await screen.findByRole('heading', { name: 'Add your schedule' });
    fireEvent.click(screen.getByRole('button', { name: 'Enter classes manually' }));

    fireEvent.click(screen.getByRole('checkbox', { name: 'I have no current classes to list.' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'I checked these classes are correct.' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save my classes' }));

    await waitFor(() => expect(mockApi).toHaveBeenCalledWith('/me/schedule', {
      slots: [], lunch: 'unknown', source: 'manual', reviewed: true
    }, 'PUT'));
  });
});

describe('ScheduleSetup screenshot OCR', () => {
  it('shows a local preview, labels OCR honestly and fills only explicit period rows after review', async () => {
    mockScheduleApi();
    mockOcr.mockImplementation(async (_source, onProgress) => {
      onProgress('recognizing text', 0.5);
      return {
        text: 'Example High School\nPeriod 4: Chemistry — Teacher: Dr. Okafor — Room: C-3\nLunch: Second\nUNUSED HEADER TEXT',
        confidence: 91,
        warnings: ['OCR is English-only and may misread handwriting; compare it with the source before studying.']
      };
    });
    renderCard();
    await screen.findByRole('heading', { name: 'Add your schedule' });
    fireEvent.click(screen.getByRole('button', { name: 'Upload screenshot' }));

    const file = new File([new Uint8Array([1, 2, 3])], 'fictional-schedule.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText(/Choose a schedule screenshot/i), { target: { files: [file] } });

    expect(await screen.findByAltText('Preview of the selected schedule screenshot')).toHaveAttribute('src', 'blob:fictional-preview');
    expect(await screen.findByLabelText('Period 4 course title')).toHaveValue('Chemistry');
    expect(screen.getByLabelText('Period 4 teacher (optional)')).toHaveValue('Dr. Okafor');
    expect(screen.getByLabelText('Period 4 room (optional)')).toHaveValue('C-3');
    expect(screen.getByLabelText('Lunch period')).toHaveValue('second');
    expect(screen.getByText(/OCR is English-only/i)).toBeInTheDocument();
    expect(screen.queryByText(/UNUSED HEADER TEXT/)).not.toBeInTheDocument();
    expect(screen.queryByText(/AI extraction/i)).not.toBeInTheDocument();

    const save = screen.getByRole('button', { name: 'Save my classes' });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'I checked these classes against my screenshot.' }));
    fireEvent.click(save);

    await waitFor(() => expect(mockApi).toHaveBeenCalledWith('/me/schedule', {
      slots: [{ period: 4, title: 'Chemistry', teacher: 'Dr. Okafor', room: 'C-3' }],
      lunch: 'second',
      source: 'screenshot',
      reviewed: true
    }, 'PUT'));
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:fictional-preview');
  });

  it('reports an image with no readable text without fabricating rows', async () => {
    mockScheduleApi();
    mockOcr.mockResolvedValue({ text: '   \n  ', confidence: 0, warnings: [] });
    renderCard();
    await screen.findByRole('heading', { name: 'Add your schedule' });
    fireEvent.click(screen.getByRole('button', { name: 'Upload screenshot' }));
    fireEvent.change(screen.getByLabelText(/Choose a schedule screenshot/i), {
      target: { files: [new File([new Uint8Array([1])], 'blank.png', { type: 'image/png' })] }
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(/No readable text was found/i);
    expect(screen.getByLabelText('Period 1 course title')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Save my classes' })).toBeDisabled();
  });

  it('handles a failed OCR honestly and keeps a manual fallback without fabricated rows', async () => {
    mockScheduleApi();
    mockOcr.mockRejectedValue(new Error('worker unavailable'));
    renderCard();
    await screen.findByRole('heading', { name: 'Add your schedule' });
    fireEvent.click(screen.getByRole('button', { name: 'Upload screenshot' }));

    fireEvent.change(screen.getByLabelText(/Choose a schedule screenshot/i), {
      target: { files: [new File([new Uint8Array([1])], 'broken.png', { type: 'image/png' })] }
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not read the screenshot text/i);
    expect(screen.getByLabelText('Period 1 course title')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Enter classes manually instead' }));

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Period 2 course title'), { target: { value: 'Geometry' } });
    expect(screen.getByRole('checkbox', { name: 'I checked these classes are correct.' })).toBeInTheDocument();
  });

  it('aborts in-flight OCR and revokes the preview when cancelled, then ignores late output', async () => {
    mockScheduleApi();
    let resolveOcr: ((value: Awaited<ReturnType<typeof ocrImage>>) => void) | undefined;
    let signalSeen: AbortSignal | undefined;
    mockOcr.mockImplementation(((_source, _progress, signal) => {
      signalSeen = signal;
      return new Promise((resolve) => { resolveOcr = resolve; });
    }) as typeof ocrImage);

    renderCard();
    await screen.findByRole('heading', { name: 'Add your schedule' });
    fireEvent.click(screen.getByRole('button', { name: 'Upload screenshot' }));
    fireEvent.change(screen.getByLabelText(/Choose a schedule screenshot/i), {
      target: { files: [new File([new Uint8Array([1])], 'schedule.webp', { type: 'image/webp' })] }
    });
    await screen.findByAltText('Preview of the selected schedule screenshot');
    await waitFor(() => expect(signalSeen).toBeDefined());

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(signalSeen?.aborted).toBe(true);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:fictional-preview');

    await act(async () => {
      resolveOcr?.({
        text: 'Period 5: Late Class',
        confidence: 90,
        warnings: []
      });
      await Promise.resolve();
    });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Enter classes manually' }));
    expect(screen.getByLabelText('Period 5 course title')).toHaveValue('');
  });

  it('drops stale editor state when the signed-in student changes', async () => {
    mockScheduleApi();
    const view = renderCard();
    await screen.findByRole('heading', { name: 'Add your schedule' });
    fireEvent.click(screen.getByRole('button', { name: 'Enter classes manually' }));
    fireEvent.change(screen.getByLabelText('Period 1 course title'), { target: { value: 'Private Class A' } });

    view.rerender(
      <ScheduleSetupProvider user={otherStudent}>
        <ScheduleSetupCard />
      </ScheduleSetupProvider>
    );

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByDisplayValue('Private Class A')).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Add your schedule' })).toBeInTheDocument();
  });
});
