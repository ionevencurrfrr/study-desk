import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HomeworkPanel } from './HomeworkPanel';
import { api } from './api';
import type { Viewer } from './api';

vi.mock('./api', () => ({ api: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const student: Viewer = {
  id: 'student-1', username: 'student.one', displayName: 'Student One',
  role: 'student', campus: 'rdhs', verified: true, leaderboardOptIn: false
};
const teacher: Viewer = {
  id: 'teacher-1', username: 'teacher.one', displayName: 'Teacher One',
  role: 'teacher', campus: 'rdhs', verified: true, leaderboardOptIn: false
};

const baseItem = {
  kind: 'class' as const,
  source: 'teacher' as const,
  subject: 'Biology',
  instructions: 'Read pages 40-52 and answer the questions.',
  dueDate: '2026-12-05',
  dueTime: null,
  dueStatus: 'tomorrow' as const,
  classId: 'class-1',
  className: 'Biology 2',
  done: false,
  doneAt: null,
  submitted: false,
  submittedAt: null,
  submission: { received: false, text: '', submittedAt: null, revision: 0 },
  feedback: [] as { id: string; text: string; teacherId: string; teacherName: string; createdAt: string }[],
  canMarkDone: true,
  canSubmit: true,
  canReview: false,
  canEdit: false
};

const preferences = {
  item: { inAppDueTomorrow: true, digestTime: '19:00', timezone: 'America/New_York' }
};
const due = {
  items: [{
    homeworkId: 'hw-1', title: 'Cell lab write-up', subject: 'Biology', dueDate: '2026-12-05',
    dueTime: null, className: 'Biology 2', childName: null
  }],
  meta: {
    enabled: true, date: '2026-12-05', timezone: 'America/New_York',
    notice: 'In-app reminders appear only while this app is open.',
    externalDelivery: { inApp: true, email: false, push: false, sms: false, note: 'No provider.' }
  }
};

describe('HomeworkPanel', () => {
  it('creates private homework, keeps done/submitted/feedback separate, submits and shows a rules checklist', async () => {
    let done = false;
    let submitted = false;
    let feedback: typeof baseItem.feedback = [];
    let createBody: unknown = null;

    vi.mocked(api).mockImplementation(async (path, body, method) => {
      if (path === '/homework?view=all') {
        return {
          items: [
            {
              ...baseItem, id: 'hw-1', title: 'Cell lab write-up', done, submitted,
              doneAt: done ? '2026-12-04T12:00:00.000Z' : null,
              submittedAt: submitted ? '2026-12-04T12:05:00.000Z' : null,
              submission: { received: submitted, text: submitted ? 'My lab answers.' : '', submittedAt: submitted ? '2026-12-04T12:05:00.000Z' : null, revision: submitted ? 1 : 0 },
              feedback
            },
            {
              ...baseItem, id: 'hw-2', kind: 'personal', source: 'personal', title: 'Study for quiz',
              classId: null, className: null, dueDate: '2026-12-06', canSubmit: false, canReview: false
            }
          ]
        };
      }
      if (path === '/reminders/preferences') return preferences;
      if (path === '/reminders/due') return due;
      if (path === '/homework/hw-1/state') {
        done = Boolean(body && (body as { done: boolean }).done);
        return { item: {} };
      }
      if (path === '/homework/hw-1/submissions' && method !== 'GET') {
        submitted = true;
        return { item: {} };
      }
      if (path === '/homework/hw-1/breakdown' && method === 'POST') {
        return {
          item: {
            homeworkId: 'hw-1', label: 'Checklist (not AI)', method: 'rules',
            notice: 'Generated from the assignment text with fixed rules, not AI.',
            steps: [
              { id: 'step-1', text: 'Read the assignment: Cell lab write-up.' },
              { id: 'step-2', text: 'Work through: Read pages 40-52 and answer the questions.' }
            ]
          }
        };
      }
      if (path === '/homework' && method !== 'GET') {
        createBody = body;
        return { item: {} };
      }
      throw new Error(`Unexpected request ${method ?? 'GET'} ${path}`);
    });

    render(<HomeworkPanel user={student} />);

    expect(screen.getByRole('heading', { name: 'Assignments' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Assignment date filter' })).toBeInTheDocument();
    expect(screen.getByText(/Study guides and teacher practice live here as assignments/)).toBeInTheDocument();
    await screen.findByRole('heading', { name: 'Cell lab write-up' });
    expect(screen.getAllByText('Not marked done').length).toBeGreaterThan(0);
    expect(screen.getAllByText('No submission received').length).toBeGreaterThan(0);
    expect(screen.getAllByText('No teacher feedback yet').length).toBeGreaterThan(0);
    expect(screen.getByText(/In-app reminders appear while this app is open/i)).toBeInTheDocument();
    expect(screen.getByText('Cell lab write-up', { selector: 'strong' })).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Mark Cell lab write-up done'));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/homework/hw-1/state', { done: true }, 'PATCH'));
    await screen.findByText(/Done \(self-reported\) on/);

    fireEvent.change(screen.getByLabelText('Submission text for Cell lab write-up'), {
      target: { value: 'My lab answers.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit work for Cell lab write-up' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/homework/hw-1/submissions', { text: 'My lab answers.' }));
    await screen.findAllByText(/Submission received/);

    fireEvent.click(screen.getByRole('button', { name: 'Get checklist for Cell lab write-up' }));
    await screen.findByText('Checklist (not AI)');
    expect(screen.getByText(/fixed rules, not AI/i)).toBeInTheDocument();
    expect(screen.getByText('Work through: Read pages 40-52 and answer the questions.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Personal assignment title'), { target: { value: 'Read poem' } });
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'English' } });
    fireEvent.change(screen.getByLabelText('Due date'), { target: { value: '2026-12-07' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save personal assignment' }));
    await waitFor(() => expect(createBody).toMatchObject({
      title: 'Read poem', subject: 'English', dueDate: '2026-12-07'
    }));
  });

  it('lets a verified teacher create a class assignment and return feedback', async () => {
    let feedback: typeof baseItem.feedback = [];
    let assignmentBody: unknown = null;

    vi.mocked(api).mockImplementation(async (path, body, method) => {
      if (path === '/homework?view=all') {
        return {
          items: [{
            ...baseItem, id: 'hw-1', title: 'Cell lab write-up', canReview: true,
            canMarkDone: false, canSubmit: false, feedback
          }]
        };
      }
      if (path === '/classes') return { items: [{ id: 'class-1', title: 'Biology 2', subject: 'Biology' }] };
      if (path === '/reminders/preferences') return preferences;
      if (path === '/reminders/due') return { ...due, items: [] };
      if (path === '/homework/assignments') {
        assignmentBody = body;
        return { item: {} };
      }
      if (path === '/homework/hw-1/submissions' && (!method || method === 'GET')) {
        return {
          items: [{
            homeworkId: 'hw-1',
            student: { id: 'student-1', username: 'student.one', displayName: 'Student One', role: 'student', campus: 'rdhs', verified: true, leaderboardOptIn: false },
            done: true, doneAt: '2026-12-04T12:00:00.000Z', submitted: true, submittedAt: '2026-12-04T12:05:00.000Z',
            text: 'My lab answers.', revision: 1, feedback
          }]
        };
      }
      if (path === '/homework/hw-1/feedback') {
        feedback = [{ id: 'f1', text: (body as { text: string }).text, teacherId: 'teacher-1', teacherName: 'Teacher One', createdAt: '2026-12-04T13:00:00.000Z' }];
        return { item: {} };
      }
      throw new Error(`Unexpected request ${method ?? 'GET'} ${path}`);
    });

    render(<HomeworkPanel user={teacher} />);

    await screen.findByText('Cell lab write-up');
    fireEvent.change(screen.getByLabelText('Class'), { target: { value: 'class-1' } });
    fireEvent.change(screen.getByLabelText('Assignment title'), { target: { value: 'Photosynthesis worksheet' } });
    fireEvent.change(screen.getByLabelText('Due date', { selector: '#assignment-due-date' }), { target: { value: '2026-12-08' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create assignment' }));
    await waitFor(() => expect(assignmentBody).toMatchObject({
      classId: 'class-1', title: 'Photosynthesis worksheet', dueDate: '2026-12-08'
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Review submissions for Cell lab write-up' }));
    await screen.findByText('Student One');
    expect(screen.getByText('My lab answers.')).toBeInTheDocument();
    expect(screen.getByText(/Done \(self-reported\)/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Feedback for Student One'), { target: { value: 'Add the diagram for question 6.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send feedback for Student One' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/homework/hw-1/feedback', {
      studentId: 'student-1', text: 'Add the diagram for question 6.'
    }));
    expect((await screen.findAllByText(/Add the diagram for question 6\./)).length).toBeGreaterThan(0);
  });
});
