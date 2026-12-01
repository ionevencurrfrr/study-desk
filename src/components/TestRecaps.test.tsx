import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { TestRecap } from '../recaps';
import { downloadText } from '../data';
import { TestRecaps } from './TestRecaps';

vi.mock('../data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../data')>();
  return { ...actual, downloadText: vi.fn() };
});

const mockDownload = vi.mocked(downloadText);

function recap(overrides: Partial<TestRecap> = {}): TestRecap {
  return {
    id: 'recap-1',
    title: 'Cell recap',
    subject: 'Biology',
    memory: 'Q: What is a cell?\nAnswer: The basic unit of life',
    notes: ['Mitochondria make ATP.'],
    questions: [
      {
        id: 'q1',
        prompt: 'What is a cell?',
        answer: 'The basic unit of life',
        checked: true,
        options: ['The basic unit of life', 'A type of rock'],
      },
      {
        id: 'q2',
        prompt: 'What does DNA carry?',
        answer: 'Genetic information',
        checked: true,
        options: [],
      },
      {
        id: 'q3',
        prompt: 'What is a ribosome?',
        answer: 'A protein builder',
        checked: false,
        options: [],
      },
    ],
    createdAt: 1,
    ...overrides,
  };
}

function renderRecaps(
  options: {
    recaps?: TestRecap[];
    isGuest?: boolean;
    onSave?: (recap: TestRecap) => void;
    onDirtyChange?: (dirty: boolean) => void;
  } = {},
) {
  const onSave = vi.fn(options.onSave ?? ((_recap: TestRecap) => {}));
  const onDelete = vi.fn();
  const onAttempt = vi.fn();
  render(
    <TestRecaps
      recaps={options.recaps ?? []}
      onSave={onSave}
      onDelete={onDelete}
      onAttempt={onAttempt}
      isGuest={options.isGuest ?? false}
      onDirtyChange={options.onDirtyChange}
    />,
  );
  return { onSave, onDelete, onAttempt };
}

function openRecap(title = 'Cell recap') {
  fireEvent.click(screen.getByRole('button', { name: `Open ${title}` }));
}

beforeEach(() => {
  cleanup();
  mockDownload.mockClear();
});

describe('TestRecaps empty state and recap generation', () => {
  it('shows the honest empty state, validates lengths, and turns remembered questions plus notes into an editable draft', () => {
    const { onSave } = renderRecaps();

    expect(screen.getByRole('heading', { name: 'Test recaps' })).toBeInTheDocument();
    expect(
      screen.getByText('Student-made recap, not an official test. Check remembered questions and answers.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Saved recaps' })).toBeInTheDocument();
    expect(screen.getByText('No saved recaps yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New recap' })).toBeInTheDocument();

    expect(screen.getByLabelText('What do you remember?')).toHaveAttribute('maxlength', '20000');
    expect(screen.getByLabelText('Recap title')).toHaveAttribute('maxlength', '120');
    expect(screen.getByLabelText('Subject (optional)')).toHaveAttribute('maxlength', '80');

    fireEvent.change(screen.getByLabelText('What do you remember?'), {
      target: {
        value:
          'Q: What is photosynthesis? Answer: Turning light into chemical energy\nPlants need sunlight and water.',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Generate recap' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Add a title for this recap.');

    fireEvent.change(screen.getByLabelText('Recap title'), { target: { value: 'x'.repeat(121) } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate recap' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Title must be 120 characters or fewer.');

    fireEvent.change(screen.getByLabelText('Recap title'), { target: { value: 'Photosynthesis recap' } });
    fireEvent.change(screen.getByLabelText('Subject (optional)'), { target: { value: 'Biology' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate recap' }));

    expect(screen.getByRole('heading', { name: 'Review your recap' })).toBeInTheDocument();
    expect(screen.getByLabelText('Recap title')).toHaveValue('Photosynthesis recap');
    expect(screen.getByLabelText('Subject (optional)')).toHaveValue('Biology');
    expect(screen.getByLabelText('Question 1 text')).toHaveValue('What is photosynthesis?');
    expect(screen.getByLabelText('Question 1 answer')).toHaveValue('Turning light into chemical energy');
    expect(screen.getByText('Plants need sunlight and water.')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Save recap' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = onSave.mock.calls[0][0] as TestRecap;
    expect(saved.title).toBe('Photosynthesis recap');
    expect(saved.subject).toBe('Biology');
    expect(saved.notes.join(' ')).toContain('Plants need sunlight and water.');
    expect(saved.questions).toHaveLength(1);
    expect(saved.questions[0].prompt).toBe('What is photosynthesis?');
    expect(saved.questions[0].answer).toBe('Turning light into chemical energy');
    expect(saved.questions[0].checked).toBe(false);
  });

  it('rejects an over-limit memory field without generating', () => {
    renderRecaps();
    fireEvent.change(screen.getByLabelText('Recap title'), { target: { value: 'Long recap' } });
    fireEvent.change(screen.getByLabelText('What do you remember?'), {
      target: { value: 'x'.repeat(20001) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Generate recap' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Memory must be 20,000 characters or fewer.');
    expect(screen.queryByRole('heading', { name: 'Review your recap' })).not.toBeInTheDocument();
  });
});

describe('TestRecaps editing and saving', () => {
  it('keeps source notes, edits question, answer and options, unchecks a changed answer, and saves only on Save', () => {
    const onDirtyChange = vi.fn();
    const { onSave } = renderRecaps({ recaps: [recap()], isGuest: true, onDirtyChange });
    openRecap();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    expect(screen.getByText('Student-made recap, not an official test. Check remembered questions and answers.')).toBeInTheDocument();
    expect(screen.getByText('Mitochondria make ATP.')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent(/temporary/i);
    expect(screen.getByLabelText('Question 1 answer')).toHaveAttribute('maxlength', '2000');

    fireEvent.change(screen.getByLabelText('Question 1 text'), {
      target: { value: 'What is the basic unit of life?' },
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.change(screen.getByLabelText('Question 1 answer'), {
      target: { value: 'A cell' },
    });
    const check = screen.getByRole('checkbox', {
      name: 'I checked this answer with my notes for question 1',
    });
    expect(check).not.toBeChecked();
    expect(check).toBeEnabled();

    fireEvent.click(check);
    expect(check).toBeChecked();

    fireEvent.change(screen.getByLabelText('Question 1 options (one per line)'), {
      target: { value: 'A cell\nA rock\nA cloud' },
    });
    fireEvent.change(screen.getByLabelText('Recap title'), { target: { value: 'Updated cell recap' } });
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Save recap' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = onSave.mock.calls[0][0] as TestRecap;
    expect(saved.title).toBe('Updated cell recap');
    expect(saved.subject).toBe('Biology');
    expect(saved.notes).toEqual(['Mitochondria make ATP.']);
    expect(saved.questions[0]).toMatchObject({
      prompt: 'What is the basic unit of life?',
      answer: 'A cell',
      checked: true,
      options: ['A cell', 'A rock', 'A cloud'],
    });
    expect(screen.getByRole('status')).toHaveTextContent(
      'Saved for this guest session only — it will disappear when this session ends.',
    );
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it('adds and removes questions with unique labels and keeps a blank answer unchecked', () => {
    renderRecaps({ recaps: [recap()] });
    openRecap();

    fireEvent.click(screen.getByRole('button', { name: 'Add question' }));
    expect(screen.getByRole('group', { name: 'Question 4' })).toBeInTheDocument();
    expect(screen.getByLabelText('Question 4 answer')).toHaveValue('');
    expect(
      screen.getByRole('checkbox', { name: 'I checked this answer with my notes for question 4' }),
    ).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Question 4 text'), {
      target: { value: 'What is the cell membrane?' },
    });
    fireEvent.change(screen.getByLabelText('Question 4 answer'), {
      target: { value: 'A boundary' },
    });
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'I checked this answer with my notes for question 4' }),
    );
    expect(
      screen.getByRole('checkbox', { name: 'I checked this answer with my notes for question 4' }),
    ).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: 'Remove question 2' }));
    expect(screen.queryByLabelText('Question 4 text')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Question 2 text')).toHaveValue('What is a ribosome?');
    expect(screen.getByLabelText('Question 3 text')).toHaveValue('What is the cell membrane?');
    expect(screen.getAllByRole('group', { name: /Question \d/ })).toHaveLength(3);
  });

  it('confirms before discarding unsaved edits when opening another recap or starting new', () => {
    const second = recap({ id: 'recap-2', title: 'Genetics recap' });
    renderRecaps({ recaps: [recap(), second] });
    openRecap();

    fireEvent.change(screen.getByLabelText('Recap title'), {
      target: { value: 'Unsaved cell recap' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'New recap' }));

    const dialog = screen.getByRole('dialog', { name: 'Unsaved changes' });
    expect(dialog).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Recap title')).toHaveValue('Unsaved cell recap');

    fireEvent.click(screen.getByRole('button', { name: 'Open Genetics recap' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(screen.getByRole('heading', { name: 'Review your recap' })).toBeInTheDocument();
    expect(screen.getByLabelText('Recap title')).toHaveValue('Genetics recap');

    fireEvent.click(screen.getByRole('button', { name: 'New recap' }));
    fireEvent.change(screen.getByLabelText('What do you remember?'), {
      target: { value: 'Unsaved new text that must not disappear silently.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open Cell recap' }));
    expect(screen.getByRole('dialog', { name: 'Unsaved changes' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(screen.getByLabelText('What do you remember?')).toHaveValue(
      'Unsaved new text that must not disappear silently.',
    );
  });

  it('deletes only after inline confirmation', () => {
    const { onDelete } = renderRecaps({ recaps: [recap(), recap({ id: 'recap-2', title: 'Genetics recap' })] });
    fireEvent.click(screen.getByRole('button', { name: 'Delete Cell recap' }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.getByText('Delete “Cell recap”? This cannot be undone.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel delete Cell recap' }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Delete Cell recap' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Delete Cell recap' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete Cell recap' }));
    expect(onDelete).toHaveBeenCalledWith('recap-1');
  });

  it('keeps a notes-only recap honest, notifies dirty changes, and lets the student add the missing question', () => {
    const onDirtyChange = vi.fn();
    const { onSave } = renderRecaps({ onDirtyChange });
    expect(screen.getByText(/no AI is used/i)).toBeInTheDocument();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    fireEvent.change(screen.getByLabelText('What do you remember?'), {
      target: {
        value:
          'Evaporation moves water into the air.\nWater vapor cools and condenses into clouds.',
      },
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.change(screen.getByLabelText('Recap title'), {
      target: { value: 'Water cycle notes' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Generate recap' }));

    expect(screen.getByText(/No clear question found in what you remembered/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Question 1 text')).not.toBeInTheDocument();
    expect(screen.getByText('Evaporation moves water into the air.')).toBeInTheDocument();
    expect(screen.getByText('Water vapor cools and condenses into clouds.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add question' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Save recap' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = onSave.mock.calls[0][0] as TestRecap;
    expect(saved.questions).toEqual([]);
    expect(saved.notes).toEqual([
      'Evaporation moves water into the air.',
      'Water vapor cools and condenses into clouds.',
    ]);
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    fireEvent.click(screen.getByRole('button', { name: 'Add question' }));
    expect(screen.getByRole('group', { name: 'Question 1' })).toBeInTheDocument();
    expect(screen.getByLabelText('Question 1 text')).toHaveValue('');
  });

  it('keeps edits and shows an alert when saving throws', () => {
    const onSave = vi.fn(() => {
      throw new Error('This profile is full.');
    });
    const onDirtyChange = vi.fn();
    renderRecaps({ recaps: [recap()], onSave, onDirtyChange });
    openRecap();

    fireEvent.change(screen.getByLabelText('Recap title'), { target: { value: 'Still here' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save recap' }));

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not save this recap. Your edits are still here. This profile is full.',
    );
    expect(screen.getByLabelText('Recap title')).toHaveValue('Still here');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  });

  it('enforces per-recap text, option and note limits without losing edits', () => {
    const longText = 'x'.repeat(2001);
    const nineOptions = Array.from({ length: 9 }, (_, index) => `Option ${index + 1}`);
    const cases: { label: string; fixture: TestRecap; message: RegExp }[] = [
      {
        label: 'question text',
        fixture: recap({
          notes: [],
          questions: [{ id: 'q1', prompt: longText, answer: 'A', checked: false, options: [] }],
        }),
        message: /Question 1 text must be 2,000 characters or fewer/,
      },
      {
        label: 'answer text',
        fixture: recap({
          notes: [],
          questions: [{ id: 'q1', prompt: 'What?', answer: longText, checked: false, options: [] }],
        }),
        message: /Question 1 answer must be 2,000 characters or fewer/,
      },
      {
        label: 'options',
        fixture: recap({
          notes: [],
          questions: [{ id: 'q1', prompt: 'What?', answer: 'A', checked: false, options: nineOptions }],
        }),
        message: /Question 1 can have up to 8 options/,
      },
      {
        label: 'option length',
        fixture: recap({
          notes: [],
          questions: [
            { id: 'q1', prompt: 'What?', answer: 'A', checked: false, options: ['y'.repeat(501)] },
          ],
        }),
        message: /Each option must be 500 characters or fewer/,
      },
      {
        label: 'notes',
        fixture: recap({ notes: [longText] }),
        message: /Note 1 must be 2,000 characters or fewer/,
      },
    ];

    cases.forEach(({ fixture, message }) => {
      cleanup();
      const { onSave } = renderRecaps({ recaps: [fixture] });
      openRecap();
      fireEvent.click(screen.getByRole('button', { name: 'Save recap' }));
      expect(screen.getByRole('alert')).toHaveTextContent(message);
      expect(onSave).not.toHaveBeenCalled();
      expect(screen.getByRole('heading', { name: 'Review your recap' })).toBeInTheDocument();
    });
  });

  it('caps questions at 60 and blocks a recap over the cap', () => {
    const questions = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        id: `q-${index}`,
        prompt: `What is item ${index + 1}?`,
        answer: `Answer ${index + 1}`,
        checked: false,
        options: [],
      }));

    renderRecaps({ recaps: [recap({ questions: questions(60) })] });
    openRecap();
    expect(screen.getByRole('button', { name: 'Add question' })).toBeDisabled();
    expect(screen.getByText('A recap can have up to 60 questions.')).toBeInTheDocument();

    cleanup();
    const { onSave } = renderRecaps({ recaps: [recap({ questions: questions(61) })] });
    openRecap();
    fireEvent.click(screen.getByRole('button', { name: 'Save recap' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'A recap can have up to 60 questions. Remove a question before saving.',
    );
    expect(onSave).not.toHaveBeenCalled();
  });

  it('blocks a new recap when the profile already has 100', () => {
    const fullProfile = Array.from({ length: 100 }, (_, index) =>
      recap({
        id: `recap-${index}`,
        title: `Recap ${index + 1}`,
        notes: [],
        questions: [],
      }),
    );
    const { onSave } = renderRecaps({ recaps: fullProfile });
    fireEvent.change(screen.getByLabelText('What do you remember?'), {
      target: { value: 'A note without a question.' },
    });
    fireEvent.change(screen.getByLabelText('Recap title'), { target: { value: 'One too many' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate recap' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save recap' }));

    expect(screen.getByRole('alert')).toHaveTextContent(
      'This profile can save up to 100 recaps. Delete one before saving a new recap.',
    );
    expect(onSave).not.toHaveBeenCalled();
  });
});


it('shows choices without marking which choice is the saved answer',()=>{renderRecaps({recaps:[recap()]});openRecap();fireEvent.click(screen.getByRole('button',{name:'Practice test'}));expect(screen.getByRole('list',{name:'Choices for question 1'})).toHaveTextContent('A type of rock');expect(screen.queryByText(/Your key:/)).not.toBeInTheDocument();});
it('clears checked status when the question changes',()=>{renderRecaps({recaps:[recap()]});openRecap();fireEvent.change(screen.getByLabelText('Question 1 text'),{target:{value:'A different question?'}});expect(screen.getByRole('checkbox',{name:'I checked this answer with my notes for question 1'})).not.toBeChecked();});
it('shows a useful error for too many generated questions',()=>{renderRecaps();fireEvent.change(screen.getByLabelText('Recap title'),{target:{value:'Many questions'}});fireEvent.change(screen.getByLabelText('What do you remember?'),{target:{value:Array.from({length:61},(_,i)=>`Q: Question ${i}?`).join('\n')}});fireEvent.click(screen.getByRole('button',{name:'Generate recap'}));expect(screen.getByRole('alert')).toHaveTextContent('60 questions');});

describe('TestRecaps practice', () => {
  it('hides keys and editor during an attempt, compares only checked nonempty keys, and reports neutral exact-match labels', () => {
    const { onAttempt } = renderRecaps({ recaps: [recap()] });
    openRecap();

    fireEvent.click(screen.getByRole('button', { name: 'Practice test' }));
    expect(screen.getByRole('heading', { name: 'Practice test' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Saved recaps' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Question 1 answer')).not.toBeInTheDocument();
    expect(screen.getByRole('list', {name:'Choices for question 1'})).toHaveTextContent('The basic unit of life');
    expect(screen.queryByText(/Your key:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Genetic information/)).not.toBeInTheDocument();
    expect(screen.queryByText(/A protein builder/)).not.toBeInTheDocument();
    expect(screen.queryByText('Mitochondria make ATP.')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Your answer to question 1'), {
      target: { value: 'The basic unit of life' },
    });
    fireEvent.change(screen.getByLabelText('Your answer to question 2'), {
      target: { value: 'Proteins' },
    });
    // Question 3 is not marked as checked, so it must be excluded even if answered.
    fireEvent.change(screen.getByLabelText('Your answer to question 3'), {
      target: { value: 'A protein builder' },
    });
    expect(onAttempt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Finish practice' }));

    expect(onAttempt).toHaveBeenCalledTimes(1);
    expect(onAttempt).toHaveBeenCalledWith(2, 1);
    expect(screen.getByRole('heading', { name: 'Practice review' })).toBeInTheDocument();
    expect(screen.getByText('1 to review')).toBeInTheDocument();
    expect(screen.getByText('This is not an official grade.')).toBeInTheDocument();
    expect(screen.getByText('Exact match')).toBeInTheDocument();
    expect(screen.getByText('Different from key')).toBeInTheDocument();
    expect(screen.getByText(/Your key: The basic unit of life/)).toBeInTheDocument();
    expect(screen.queryByText(/\bCorrect\b/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\bWrong\b/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retake practice' }));
    expect(screen.getByLabelText('Your answer to question 1')).toHaveValue('');
    expect(screen.queryByText(/Your key: The basic unit of life/)).not.toBeInTheDocument();
  });

  it('does not score when no checked keys were compared, and lets the student review and edit', () => {
    const unverified = recap({
      questions: [
        {
          id: 'q1',
          prompt: 'What is a cell?',
          answer: 'The basic unit of life',
          checked: false,
          options: [],
        },
      ],
    });
    const { onAttempt } = renderRecaps({ recaps: [unverified] });
    openRecap();
    fireEvent.click(screen.getByRole('button', { name: 'Practice test' }));
    fireEvent.change(screen.getByLabelText('Your answer to question 1'), {
      target: { value: 'The basic unit of life' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Finish practice' }));

    expect(onAttempt).not.toHaveBeenCalled();
    expect(screen.getByText('No checked answers to compare. Check an answer in review before practicing for a comparison.')).toBeInTheDocument();
    expect(screen.queryByText(/\d+ to review/)).not.toBeInTheDocument();
    expect(screen.getByText('Not compared — answer not checked')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Review and edit' }));
    expect(screen.getByRole('heading', { name: 'Review your recap' })).toBeInTheDocument();
    expect(screen.getByLabelText('Question 1 answer')).toHaveValue('The basic unit of life');
  });

  it('warns that downloads are unencrypted and include answers, and renders strings without HTML injection', () => {
    const injected = '<img src=x onerror="alert(1)">';
    const withMarkup = recap({
      title: 'Cell recap',
      notes: [injected],
      questions: [
        {
          id: 'q1',
          prompt: injected,
          answer: 'The basic unit of life',
          checked: true,
          options: [],
        },
      ],
    });
    const { container } = render(
      <TestRecaps recaps={[withMarkup]} onSave={vi.fn()} onDelete={vi.fn()} onAttempt={vi.fn()} isGuest={false} />,
    );
    openRecap();

    expect(
      within(screen.getByRole('region', { name: 'Notes kept from your writing' })).getByText(injected),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Question 1 text')).toHaveValue(injected);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('Download is an unencrypted .txt file. It includes your answers.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Download recap (.txt)' }));
    expect(mockDownload).toHaveBeenCalledTimes(1);
    const [text, filename, type] = mockDownload.mock.calls[0];
    expect(text).toContain('The basic unit of life');
    expect(filename).toBe('cell-recap.txt');
    expect(type).toBe('text/plain');
  });
});

it('adds encouragement to the recap practice summary without claiming an official grade',()=>{renderRecaps({recaps:[recap()]});openRecap();fireEvent.click(screen.getByRole('button',{name:'Practice test'}));fireEvent.change(screen.getByLabelText('Your answer to question 1'),{target:{value:'The basic unit of life'}});fireEvent.click(screen.getByRole('button',{name:'Finish practice'}));expect(screen.getByText(/Nice focus/)).toBeInTheDocument();expect(screen.getByText('This is not an official grade.')).toBeInTheDocument();});
