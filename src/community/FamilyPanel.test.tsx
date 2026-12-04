import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FamilyPanel } from './FamilyPanel';
import { api } from './api';
import type { Viewer } from './api';

vi.mock('./api', () => ({ api: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const child: Viewer = {
  id: 'child-1', username: 'student.one', displayName: 'Student One',
  role: 'student', campus: 'rdhs', verified: true, leaderboardOptIn: false
};
const parent: Viewer = {
  id: 'parent-1', username: 'parent.one', displayName: 'Parent One',
  role: 'parent', campus: 'rdhs', verified: true, leaderboardOptIn: false
};
const admin: Viewer = {
  id: 'admin-1', username: 'admin.one', displayName: 'Admin One',
  role: 'admin', campus: 'rdhs', verified: true, leaderboardOptIn: false
};

const link = {
  id: 'link-1', parentId: 'parent-1', childId: 'child-1', status: 'approved' as const,
  relationship: 'Parent', requestedAt: '2026-12-01T12:00:00.000Z',
  approvedAt: '2026-12-02T12:00:00.000Z', revokedAt: null,
  parent, child
};

const childHomework = {
  id: 'hw-1', childId: 'child-1', title: 'Cell lab write-up', subject: 'Biology',
  instructions: 'Read pages 40-52.', dueDate: '2026-12-05', dueTime: null, dueStatus: 'tomorrow',
  className: 'Biology 2', done: true, doneAt: '2026-12-04T12:00:00.000Z',
  submitted: true, submittedAt: '2026-12-04T12:05:00.000Z', submissionText: 'My lab answers.',
  feedback: [{ id: 'f1', text: 'Add the diagram for question 6.', teacherName: 'Teacher One', createdAt: '2026-12-04T13:00:00.000Z' }]
};

const quizSummary = {
  id: 'set-1', title: 'Biology review', subject: 'Biology', className: 'Biology 2',
  cardCount: 2, version: 1, keysIncluded: true
};

describe('FamilyPanel', () => {
  it('lets a parent request a link, view permitted child homework and quiz using permitted keys', async () => {
    let requestBody: unknown = null;
    let quizBody: unknown = null;

    vi.mocked(api).mockImplementation(async (path, body, method) => {
      if (path === '/family/requests' && body === undefined) {
        return { items: [{ ...link, status: 'pending', approvedAt: null }] };
      }
      if (path === '/family/requests' && body !== undefined) {
        requestBody = body;
        return { item: { ...link, status: 'pending' } };
      }
      if (path === '/family/children') {
        return { items: [{ linkId: 'link-1', linkedAt: '2026-12-02T12:00:00.000Z', child }] };
      }
      if (path === '/family/children/child-1/homework') return { items: [childHomework] };
      if (path === '/family/children/child-1/quiz-sets') return { items: [quizSummary] };
      if (path === '/family/children/child-1/quiz-sets/set-1' && (!method || method === 'GET')) {
        return {
          item: {
            id: 'set-1', title: 'Biology review', subject: 'Biology', className: 'Biology 2',
            keyLabel: 'Parent-view answer key', notice: 'Draft keys are not exposed.',
            cards: [
              { id: 'card-1', prompt: '2 + 2 = ?', answer: '4' },
              { id: 'card-2', prompt: 'Capital of New Jersey?', answer: 'Trenton' }
            ]
          }
        };
      }
      if (path === '/family/children/child-1/quiz-sets/set-1/check') {
        quizBody = body;
        return {
          item: {
            score: { correct: 1, total: 2 },
            results: [
              { cardId: 'card-1', answer: '4', expected: '4', correct: true },
              { cardId: 'card-2', answer: 'Newark', expected: 'Trenton', correct: false }
            ]
          }
        };
      }
      throw new Error(`Unexpected request ${method ?? 'GET'} ${path}`);
    });

    render(<FamilyPanel user={parent} />);

    await screen.findByRole('heading', { name: 'Cell lab write-up' });
    expect(screen.getByText('Teacher assignment')).toBeInTheDocument();
    expect(screen.getByText(/Done \(self-reported\)/)).toBeInTheDocument();
    expect(screen.getByText(/Submission received/)).toBeInTheDocument();
    expect((await screen.findAllByText(/Add the diagram for question 6\./)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Private journal/)).toBeNull();

    fireEvent.change(screen.getByLabelText('Child’s username'), { target: { value: 'student.one' } });
    expect(screen.getByLabelText('Child’s username')).toHaveValue('student.one');
    fireEvent.change(screen.getByLabelText('Relationship (optional)'), { target: { value: 'Parent' } });
    fireEvent.click(screen.getByRole('button', { name: 'Request family link' }));
    await waitFor(() => expect(requestBody).toMatchObject({ childUsername: 'student.one', relationship: 'Parent' }));
    await screen.findByText(/verified administrator must approve/i);

    // Answers are not rendered before the parent checks the quiz.
    expect(screen.queryByText('Trenton')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open quiz: Biology review' }));
    await screen.findByText('2 + 2 = ?');
    expect(screen.queryByText('Trenton')).toBeNull();
    fireEvent.change(screen.getByLabelText('2 + 2 = ?'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Capital of New Jersey?'), { target: { value: 'Newark' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check quiz answers' }));
    await screen.findByText('Quiz score: 1 of 2');
    expect(screen.getByText(/Expected Trenton/)).toBeInTheDocument();
    expect(quizBody).toEqual({
      answers: [
        { cardId: 'card-1', answer: '4' },
        { cardId: 'card-2', answer: 'Newark' }
      ]
    });
  });

  it('gives a verified admin the request list with approve and revoke controls', async () => {
    let status: 'pending' | 'approved' | 'revoked' = 'pending';
    const decisions: { status: string }[] = [];

    vi.mocked(api).mockImplementation(async (path, body, method) => {
      if (path.startsWith('/family/requests?status=')) {
        return { items: [{ ...link, status }] };
      }
      if (path === '/family/requests/link-1' && method === 'PATCH') {
        status = (body as { status: 'approved' | 'revoked' }).status;
        decisions.push(body as { status: string });
        return { item: { ...link, status } };
      }
      throw new Error(`Unexpected request ${method ?? 'GET'} ${path}`);
    });

    render(<FamilyPanel user={admin} />);

    await screen.findByText('Student One');
    expect(screen.getByText(/child of Parent One/)).toBeInTheDocument();
    expect(screen.getByText(/also verifies the parent account/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Approve link for Student One' }));
    await waitFor(() => expect(decisions).toEqual([{ status: 'approved' }]));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Approve link for Student One' })).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Revoke link for Student One' }));
    await waitFor(() => expect(decisions).toEqual([{ status: 'approved' }, { status: 'revoked' }]));
  });

  it('shows a student their guardian links and lets them revoke one', async () => {
    let status: 'approved' | 'revoked' = 'approved';
    const deletes: string[] = [];

    vi.mocked(api).mockImplementation(async (path, _body, method) => {
      if (path === '/family/links' && (!method || method === 'GET')) {
        return { items: [{ ...link, status }] };
      }
      if (path === '/family/links/link-1' && method === 'DELETE') {
        deletes.push(path);
        status = 'revoked';
        return { item: { ...link, status } };
      }
      throw new Error(`Unexpected request ${method ?? 'GET'} ${path}`);
    });

    render(<FamilyPanel user={child} />);

    await screen.findByText('Parent One');
    fireEvent.click(screen.getByRole('button', { name: 'Revoke link with Parent One' }));
    await waitFor(() => expect(deletes).toEqual(['/family/links/link-1']));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Revoke link with Parent One' })).toBeNull());
    expect(screen.getByText('revoked')).toBeInTheDocument();
  });
});
