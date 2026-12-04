import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from './api';
import { StudySetsPanel, parseCardsFromNotes } from './StudySetsPanel';

vi.mock('./api', () => ({ api: vi.fn() }));
vi.mock('../import', () => ({ extractFiles: vi.fn() }));

import { api } from './api';
import { extractFiles } from '../import';

const mockedApi = vi.mocked(api);
const mockedExtract = vi.mocked(extractFiles);

const viewer: Viewer = {
  id: 'user-a',
  username: 'ana.lee',
  displayName: 'Ana Lee',
  role: 'student',
  campus: 'rdhs',
  verified: true,
  leaderboardOptIn: false,
};

const peer: Viewer = {
  id: 'user-b',
  username: 'ben.park',
  displayName: 'Ben Park',
  role: 'student',
  campus: 'rdhs',
  verified: true,
  leaderboardOptIn: false,
};

const cards = [
  { id: 'c1', prompt: 'What is evaporation?', answer: 'Liquid water changing into water vapor' },
  { id: 'c2', prompt: 'What is condensation?', answer: 'Water vapor changing into liquid water' },
];

const studySet = {
  id: 'set-1',
  ownerId: viewer.id,
  owner: viewer,
  classId: null,
  title: 'Water cycle',
  subject: 'Science',
  sourceText: 'What is evaporation?\tLiquid water changing into water vapor',
  cards,
  published: false,
  version: 1,
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
  access: 'owner' as const,
  permission: 'edit' as const,
  canEdit: true,
  canPublish: false,
  shares: [],
};

const questions = [
  {
    id: 'q1',
    prompt: cards[0].prompt,
    options: [cards[0].answer, cards[1].answer],
  },
  {
    id: 'q2',
    prompt: cards[1].prompt,
    options: [cards[0].answer, cards[1].answer],
  },
];

const practiceStart = {
  attemptId: 'attempt-1',
  mode: 'quiz' as const,
  title: studySet.title,
  total: 2,
  questions,
  disclaimer: 'Practice result only — it is not a class grade and it does not measure intelligence.',
};

const practiceReport = {
  attemptId: 'attempt-1',
  score: { correct: 2, total: 2, percent: 100 },
  results: [
    {
      questionId: 'q1',
      prompt: cards[0].prompt,
      yourAnswer: cards[0].answer,
      correctAnswer: cards[0].answer,
      correct: true,
    },
    {
      questionId: 'q2',
      prompt: cards[1].prompt,
      yourAnswer: cards[1].answer,
      correctAnswer: cards[1].answer,
      correct: true,
    },
  ],
  disclaimer: 'Practice result only — it is not a class grade and it does not measure intelligence.',
};

function challengeFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: 'challenge-1',
    setId: studySet.id,
    set: { id: studySet.id, title: studySet.title, subject: 'Science', version: 1 },
    status: 'pending',
    creator: viewer,
    opponent: peer,
    questionCount: 2,
    total: 2,
    questions,
    createdAt: '2026-09-02T00:00:00.000Z',
    acceptedAt: null,
    completedAt: null,
    yourResponse: null,
    opponentSubmitted: false,
    opponentScore: null,
    result: null,
    mode: 'async' as const,
    live: false as const,
    notice: 'Not a live match. Each student answers on their own time; scores appear after both submit.',
    disclaimer: 'Practice result only — it is not a class grade and it does not measure intelligence.',
    ...overrides,
  };
}

beforeEach(() => {
  mockedApi.mockReset();
  mockedExtract.mockReset();
});

afterEach(cleanup);

describe('note parsing', () => {
  it('uses only explicit term/definition separators and never invents an answer', () => {
    const parsed = parseCardsFromNotes(
      [
        'Evaporation\tLiquid water changing into vapor',
        'Condensation = Water vapor changing into liquid water',
        'Precipitation - Water falling from clouds',
        'Photosynthesis: Plants make sugar from light',
        'A heading with no definition',
        'https://example.com/notes',
      ].join('\n')
    );
    expect(parsed.cards).toHaveLength(4);
    expect(parsed.cards[0]).toEqual({
      prompt: 'Evaporation',
      answer: 'Liquid water changing into vapor',
    });
    expect(parsed.skipped).toBe(2);
    expect(parsed.cards.some((card) => card.prompt === 'https')).toBe(false);
  });
});

describe('StudySetsPanel', () => {
  it('lets a challenge creator cancel an active match',async()=>{mockedApi.mockImplementation(async path=>path.startsWith('/challenges')?{items:[{...challengeFixture(),status:'active',creator:viewer,opponent:peer}]} as never:{items:[studySet]} as never);render(<StudySetsPanel user={viewer}/>);expect(await screen.findByRole('button',{name:'Cancel challenge'})).toBeTruthy();});
  it('lets a parent create personal study material without pretending it belongs to a child', async () => {
    mockedApi.mockResolvedValue({items:[]});
    render(<StudySetsPanel user={{...viewer,role:'parent'}}/>);
    await screen.findByRole('button',{name:'New study set'});
    expect(mockedApi).toHaveBeenCalledWith('/sets');
    expect(screen.queryByText(/select a child/i)).toBeNull();
  });
  it('lets the owner explicitly delete their set through the server', async () => {
    mockedApi.mockImplementation(async (path) => path.startsWith('/sets') ? {items:[studySet]} as never : {items:[]} as never);
    const confirm=vi.spyOn(window,'confirm').mockReturnValue(true);
    render(<StudySetsPanel user={viewer}/>);
    fireEvent.click(await screen.findByRole('button',{name:'Delete Water cycle'}));
    await waitFor(()=>expect(mockedApi).toHaveBeenCalledWith('/sets/set-1',undefined,'DELETE'));
    confirm.mockRestore();
  });
  it('runs a server-scored quiz and shows the returned practice report', async () => {
    mockedApi.mockImplementation(async (path, body, method) => {
      if (path === '/sets' && body === undefined) return { items: [studySet] } as never;
      if (path === '/challenges?box=all') return { items: [] } as never;
      if (path === '/sets/set-1/practice' && method === 'POST') return { item: practiceStart } as never;
      if (path === '/practice/attempt-1/submit' && method === 'POST') return { item: practiceReport } as never;
      throw new Error(`Unexpected request ${method ?? 'GET'} ${path}`);
    });

    render(<StudySetsPanel user={viewer} />);
    expect(await screen.findByRole('heading', { name: 'Water cycle' })).toBeInTheDocument();
    expect(screen.getByText(/1 card|2 cards/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Quiz practice' }));
    expect(await screen.findByRole('heading', { name: /Quiz · Water cycle/ })).toBeInTheDocument();
    const groups = within(screen.getByRole('region',{name:/Practice quiz|Challenge questions/})).getAllByRole('group');
    expect(groups).toHaveLength(2);
    fireEvent.click(within(groups[0]).getByLabelText(cards[0].answer));
    fireEvent.click(within(groups[1]).getByLabelText(cards[1].answer));
    expect(mockedApi.mock.calls.some(([path]) => path === '/practice/attempt-1/submit')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Submit answers' }));
    expect(await screen.findByRole('heading', { name: 'Practice report' })).toBeInTheDocument();
    expect(screen.getByText(/Score: 2 \/ 2 \(100%\)/)).toBeInTheDocument();
    expect(screen.getByText(/not a class grade/i)).toBeInTheDocument();
    expect(mockedApi).toHaveBeenCalledWith(
      '/practice/attempt-1/submit',
      {
        answers: {
          q1: cards[0].answer,
          q2: cards[1].answer,
        },
      },
      'POST'
    );
  });

  it('builds editable cards from pasted notes and saves only on an explicit action', async () => {
    let savedBody: Record<string, unknown> | undefined;
    mockedApi.mockImplementation(async (path, body, method) => {
      if (path === '/sets' && body === undefined) return { items: [] } as never;
      if (path === '/challenges?box=all') return { items: [] } as never;
      if (path === '/sets' && body !== undefined) {
        savedBody = body as Record<string, unknown>;
        return {
          item: {
            ...studySet,
            id: 'set-new',
            cards: (body as { cards: typeof cards }).cards.map((card, index) => ({ ...card, id: `c${index}` })),
          },
        } as never;
      }
      throw new Error(`Unexpected request ${method ?? 'GET'} ${path}`);
    });

    render(<StudySetsPanel user={viewer} />);
    await waitFor(() => expect(mockedApi).toHaveBeenCalledWith('/sets'));
    fireEvent.click(screen.getByRole('button', { name: 'New study set' }));

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Biology review' } });
    fireEvent.change(screen.getByLabelText('Notes'), {
      target: {
        value: [
          'Mitochondria\tPowerhouse of the cell',
          'Ribosome = Builds proteins',
          'A stray heading without a definition',
        ].join('\n'),
      },
    });
    expect(mockedApi.mock.calls.some(([, , method]) => method === 'POST')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Build cards from notes' }));

    expect(screen.getByDisplayValue('Mitochondria')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Powerhouse of the cell')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Ribosome')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('A stray heading without a definition')).not.toBeInTheDocument();
    expect(screen.getByText(/1 line was left in the source only/)).toBeInTheDocument();
    expect(mockedApi.mock.calls.some(([, , method]) => method === 'POST')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Save study set' }));
    expect(await screen.findByText(/Study set saved/)).toBeInTheDocument();
    expect(savedBody?.title).toBe('Biology review');
    expect(savedBody?.sourceText).toContain('A stray heading without a definition');
    expect((savedBody?.cards as unknown[]).length).toBe(2);
    expect((savedBody?.cards as { prompt: string }[]).map((card) => card.prompt)).toEqual([
      'Mitochondria',
      'Ribosome',
    ]);
  });

  it('extracts a file locally, then waits for an explicit save', async () => {
    mockedExtract.mockResolvedValue([
      {
        name: 'notes.docx',
        kind: 'docx',
        pages: [{ id: 'p1', documentId: 'd1', number: 1, label: 'Section 1', text: 'Osmosis\tWater moving across a membrane' }],
        warnings: [],
      },
    ] as never);
    let savedBody: Record<string, unknown> | undefined;
    mockedApi.mockImplementation(async (path, body, method) => {
      if (path === '/sets' && body === undefined) return { items: [] } as never;
      if (path === '/challenges?box=all') return { items: [] } as never;
      if (path === '/sets' && body !== undefined) {
        savedBody = body as Record<string, unknown>;
        return { item: { ...studySet, id: 'set-file' } } as never;
      }
      throw new Error(`Unexpected request ${method ?? 'GET'} ${path}`);
    });

    render(<StudySetsPanel user={viewer} />);
    fireEvent.click(await screen.findByRole('button', { name: 'New study set' }));
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Osmosis notes' } });
    const file = new File(['local bytes'], 'notes.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    fireEvent.change(screen.getByLabelText(/Extract from a file/), { target: { files: [file] } });

    expect(await screen.findByText(/Extracted 1 file locally/)).toBeInTheDocument();
    expect(mockedExtract).toHaveBeenCalledTimes(1);
    expect(mockedApi.mock.calls.some(([, , method]) => method === 'POST')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Build cards from notes' }));
    expect(screen.getByDisplayValue('Osmosis')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save study set' }));
    await waitFor(() => expect(savedBody).toBeDefined());
    expect(savedBody?.sourceText).toContain('Water moving across a membrane');
    expect((savedBody?.cards as { answer: string }[])[0].answer).toBe('Water moving across a membrane');
  });

  it('shares only by named classmate and shows the server authorization error', async () => {
    mockedApi.mockImplementation(async (path, body, method) => {
      if (path === '/sets' && body === undefined) return { items: [studySet] } as never;
      if (path === '/challenges?box=all') return { items: [] } as never;
      if (path === '/sets/set-1/shares' && method === 'POST') {
        if ((body as { username: string }).username !== 'ben.park') {
          throw new Error('Study sets can only be shared with approved students.');
        }
        return {
          item: { userId: peer.id, permission: 'edit', user: peer, createdAt: '2026-09-03T00:00:00.000Z' },
        } as never;
      }
      if (path === '/sets/set-1' && method === undefined) {
        return {
          item: {
            ...studySet,
            shares: [{ userId: peer.id, permission: 'edit', user: peer, createdAt: '2026-09-03T00:00:00.000Z' }],
          },
        } as never;
      }
      throw new Error(`Unexpected request ${method ?? 'GET'} ${path}`);
    });

    render(<StudySetsPanel user={viewer} />);
    expect(await screen.findByRole('heading', { name: 'Water cycle' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    const shareForm = screen.getByRole('form', { name: 'Share Water cycle' });
    fireEvent.change(within(shareForm).getByLabelText('Classmate username to share with'), { target: { value: 'not.a.peer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Share set' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/approved students/i);

    fireEvent.change(within(shareForm).getByLabelText('Classmate username to share with'), { target: { value: 'ben.park' } });
    fireEvent.change(within(shareForm).getByLabelText('Permission'), { target: { value: 'edit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Share set' }));
    expect(await screen.findByText(/Shared with that classmate/)).toBeInTheDocument();
    expect(screen.getByText(/Ben Park · edit/)).toBeInTheDocument();
  });

  it('shows an async challenge, accepts it, and shows only the server result after answering', async () => {
    const incoming = challengeFixture({ creator: peer, opponent: viewer });
    mockedApi.mockImplementation(async (path, body, method) => {
      if (path === '/sets' && body === undefined) return { items: [studySet] } as never;
      if (path === '/challenges?box=all') return { items: [incoming] } as never;
      if (path === '/challenges/challenge-1/accept' && method === 'POST') {
        return { item: challengeFixture({ creator: peer, opponent: viewer, status: 'active', acceptedAt: '2026-09-02T01:00:00.000Z' }) } as never;
      }
      if (path === '/challenges/challenge-1/answers' && method === 'POST') {
        const submitted = body as { answers: Record<string, string> };
        const completed = challengeFixture({
          creator: peer,
          opponent: viewer,
          status: 'completed',
          acceptedAt: '2026-09-02T01:00:00.000Z',
          completedAt: '2026-09-02T02:00:00.000Z',
          yourResponse: {
            correct: 2,
            total: 2,
            scorePercent: 100,
            submittedAt: '2026-09-02T02:00:00.000Z',
            results: [
              {
                questionId: 'q1',
                prompt: cards[0].prompt,
                yourAnswer: submitted.answers.q1,
                correctAnswer: cards[0].answer,
                correct: true,
              },
              {
                questionId: 'q2',
                prompt: cards[1].prompt,
                yourAnswer: submitted.answers.q2,
                correctAnswer: cards[1].answer,
                correct: true,
              },
            ],
          },
          opponentSubmitted: true,
          opponentScore: { correct: 1, total: 2 },
          result: { winnerId: viewer.id, tied: false, scores: { [peer.id]: 1, [viewer.id]: 2 } },
        });
        return { item: completed } as never;
      }
      throw new Error(`Unexpected request ${method ?? 'GET'} ${path}`);
    });

    render(<StudySetsPanel user={viewer} />);
    expect(await screen.findByText(/Not live\./)).toBeInTheDocument();
    expect(screen.getByText('Async · not live')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Accept challenge' }));
    expect(await screen.findByRole('button', { name: 'Answer challenge' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Answer challenge' }));

    const groups = within(screen.getByRole('region',{name:/Practice quiz|Challenge questions/})).getAllByRole('group');
    fireEvent.click(within(groups[0]).getByLabelText(cards[0].answer));
    fireEvent.click(within(groups[1]).getByLabelText(cards[1].answer));
    fireEvent.click(screen.getByRole('button', { name: 'Submit answers' }));

    expect(await screen.findByRole('heading', { name: 'Challenge report' })).toBeInTheDocument();
    expect(screen.getByText(/You scored 2 \/ 2/)).toBeInTheDocument();
    expect(screen.getByText(/Ben Park 1 · Ana Lee 2|Ana Lee 2|Ben Park 1/)).toBeInTheDocument();
  });

  it('reports an issue only on shared released material with the student disclaimer', async () => {
    const shared = { ...studySet, access: 'shared' as const, permission: 'view' as const, canEdit: false, shares: undefined };
    mockedApi.mockImplementation(async (path, body, method) => {
      if (path === '/sets' && body === undefined) return { items: [shared] } as never;
      if (path === '/challenges?box=all') return { items: [] } as never;
      if (path === '/sets/set-1/reports' && body !== undefined) {
        return {
          item: {
            id: 'report-1',
            setId: 'set-1',
            setTitle: 'Water cycle',
            cardId: cards[0].id,
            cardPrompt: cards[0].prompt,
            reason: (body as { reason: string }).reason,
            note: '',
            status: 'open',
            createdAt: '2026-09-04T00:00:00.000Z',
            reporter: viewer,
            disclaimer:
              'Student-reported issue. This is not an official grade or a verified answer key; a teacher or administrator must review it.',
          },
        } as never;
      }
      throw new Error(`Unexpected request ${method ?? 'GET'} ${path}`);
    });

    render(<StudySetsPanel user={viewer} />);
    expect(await screen.findByRole('heading', { name: 'Water cycle' })).toBeInTheDocument();
    expect(screen.getByText('Shared · view only')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Report issue' }));
    fireEvent.change(screen.getByLabelText('Card'), { target: { value: cards[0].id } });
    fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
    expect(await screen.findByRole('heading', { name: 'Report sent' })).toBeInTheDocument();
    expect(screen.getByText(/not an official grade/i)).toBeInTheDocument();
    expect(mockedApi).toHaveBeenCalledWith('/sets/set-1/reports', {
      reason: 'wrong_answer',
      cardId: cards[0].id,
    }, 'POST');
  });

  it('lets the owner teacher publish a draft and moderate student issue reports', async () => {
    const teacher: Viewer = { ...viewer, id: 'teacher-1', username: 'teach.one', displayName: 'Teacher One', role: 'teacher' };
    const draft = {
      ...studySet,
      id: 'set-class',
      ownerId: teacher.id,
      owner: teacher,
      classId: 'class-bio',
      title: 'Class water cycle',
      published: false,
      canPublish: true,
    };
    const report = {
      id: 'report-1',
      setId: 'set-class',
      setTitle: 'Class water cycle',
      cardId: cards[0].id,
      cardPrompt: cards[0].prompt,
      reason: 'wrong_answer',
      note: 'Please check the key.',
      status: 'open',
      createdAt: '2026-09-04T00:00:00.000Z',
      reporter: peer,
      disclaimer:
        'Student-reported issue. This is not an official grade or a verified answer key; a teacher or administrator must review it.',
    };
    mockedApi.mockImplementation(async (path, body, method) => {
      if (path === '/sets' && body === undefined) return { items: [draft] } as never;
      if (path === '/classes') return { items: [{ id: 'class-bio', title: 'Biology 2' }] } as never;
      if (path === '/sets/set-class/publish' && body !== undefined) {
        return { item: { ...draft, published: (body as { published: boolean }).published } } as never;
      }
      if (path === '/sets/set-class/reports' && method === undefined) return { items: [report] } as never;
      if (path === '/sets/set-class/reports/report-1' && method === 'PATCH') {
        return { item: { ...report, status: (body as { status: string }).status } } as never;
      }
      throw new Error(`Unexpected request ${method ?? 'GET'} ${path}`);
    });

    render(<StudySetsPanel user={teacher} />);
    expect(await screen.findByRole('heading', { name: 'Class water cycle' })).toBeInTheDocument();
    expect(screen.getByText('Teacher draft')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Publish to class' }));
    expect(await screen.findByText('Published to class')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unpublish' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Review reports' }));
    expect(await screen.findByRole('heading', { name: 'Reported issues · Class water cycle' })).toBeInTheDocument();
    expect(screen.getByText(/not an official grade/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mark resolved' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Mark resolved' })).toBeNull());
    expect(screen.getByText(/resolved/)).toBeInTheDocument();
  });

  it('gives a linked parent a read-only family view and no private child sets', async () => {
    const parent: Viewer = { ...viewer, id: 'parent-1', username: 'pat.one', displayName: 'Pat One', role: 'parent' };
    mockedApi.mockImplementation(async (path) => {
      if (path === '/sets?childId=child-1') {
        return { items: [{ ...studySet, access: 'parent', permission: 'view', canEdit: false, owner: peer }] } as never;
      }
      throw new Error(`Unexpected request ${path}`);
    });

    render(<StudySetsPanel user={parent} childId="child-1" />);
    expect(await screen.findByRole('heading', { name: 'Water cycle' })).toBeInTheDocument();
    expect(screen.getByText('Family view')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New study set' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Quiz practice' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Report issue' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Flashcards' }));
    expect(await screen.findByRole('heading', { name: /Flashcards · Water cycle/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
    expect(screen.getByText(cards[0].answer)).toBeInTheDocument();
    expect(mockedApi.mock.calls.some(([path]) => path.includes('/practice'))).toBe(false);
  });
});
