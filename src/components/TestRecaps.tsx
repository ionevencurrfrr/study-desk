import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Download,
  FileText,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import {
  buildRecap,
  compareRecapAnswer,
  recapToText,
  type RecapQuestion,
  type TestRecap,
} from '../recaps';
import {StudyCountdown} from './StudyCountdown';
import {sessionEncouragement} from '../engine/coaching';
import { downloadText } from '../data';
import '../recaps.css';

export interface TestRecapsProps {
  recaps: TestRecap[];
  onSave: (recap: TestRecap) => void;
  onDelete: (id: string) => void;
  onAttempt: (attempted: number, matched: number) => void;
  isGuest: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}

type Mode = 'edit' | 'practice' | 'results';

interface ResultRow {
  id: string;
  prompt: string;
  given: string;
  key: string;
  checked: boolean;
  verdict: 'match' | 'different' | 'unscored';
}

interface AttemptResult {
  rows: ResultRow[];
  attempted: number;
  matched: number;
  different: number;
  unscored: number;
}

type PendingSwitch = { kind: 'new' } | { kind: 'open'; id: string };

const MAX_MEMORY = 20000;
const MAX_TITLE = 120;
const MAX_SUBJECT = 80;
const MAX_RECAPS = 100;
const MAX_QUESTIONS = 60;
const MAX_QUESTION_TEXT = 2000;
const MAX_NOTE_LINE = 2000;
const MAX_OPTIONS = 8;
const MAX_OPTION_LENGTH = 500;

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `question-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function makeQuestion(): RecapQuestion {
  return { id: makeId(), prompt: '', answer: '', checked: false, options: [] };
}

function cloneRecap(recap: TestRecap): TestRecap {
  return {
    ...recap,
    notes: [...recap.notes],
    questions: recap.questions.map((question) => ({ ...question, options: [...question.options] })),
  };
}

function optionText(question: RecapQuestion, optionTexts: Record<string, string>): string {
  return optionTexts[question.id] ?? question.options.join('\n');
}

function parseOptions(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function slugify(value: string): string {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'recap'
  );
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function TestRecaps({
  recaps,
  onSave,
  onDelete,
  onAttempt,
  isGuest,
  onDirtyChange,
}: TestRecapsProps) {
  const [mode, setMode] = useState<Mode>('edit');
  const [draft, setDraft] = useState<TestRecap | null>(null);
  const [memory, setMemory] = useState('');
  const [composeTitle, setComposeTitle] = useState('');
  const [composeSubject, setComposeSubject] = useState('');
  const [optionTexts, setOptionTexts] = useState<Record<string, string>>({});
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [attemptQuestions, setAttemptQuestions] = useState<RecapQuestion[]>([]);
  const [result, setResult] = useState<AttemptResult | null>(null);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitch | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const dirtyReporter = useRef(onDirtyChange);
  const attemptFinished = useRef(false);

  const composeDirty =
    !draft && Boolean(memory.trim() || composeTitle.trim() || composeSubject.trim());
  const hasUnsavedChanges = dirty || composeDirty;
  const practiceReady = Boolean(draft?.questions.some((question) => question.prompt.trim()));

  useEffect(() => {
    dirtyReporter.current = onDirtyChange;
    onDirtyChange?.(hasUnsavedChanges);
  }, [onDirtyChange, hasUnsavedChanges]);

  function clearMessages() {
    setError('');
    setStatus('');
  }

  function updateDraft(recipe: (current: TestRecap) => TestRecap) {
    setDraft((current) => (current ? recipe(current) : current));
    setDirty(true);
    setError('');
    setStatus('');
  }

  function resetToNew() {
    attemptFinished.current = false;
    setDraft(null);
    setMemory('');
    setComposeTitle('');
    setComposeSubject('');
    setOptionTexts({});
    setAnswers({});
    setAttemptQuestions([]);
    setResult(null);
    setMode('edit');
    setDirty(false);
    setConfirmDeleteId(null);
    clearMessages();
  }

  function loadRecap(id: string) {
    const found = recaps.find((recap) => recap.id === id);
    if (!found) return;
    attemptFinished.current = false;
    const copy = cloneRecap(found);
    setDraft(copy);
    setMemory(copy.memory);
    setComposeTitle(copy.title);
    setComposeSubject(copy.subject);
    setOptionTexts(
      Object.fromEntries(copy.questions.map((question) => [question.id, question.options.join('\n')])),
    );
    setAnswers({});
    setAttemptQuestions([]);
    setResult(null);
    setMode('edit');
    setDirty(false);
    setConfirmDeleteId(null);
    clearMessages();
  }

  function requestNew() {
    if (hasUnsavedChanges) {
      setPendingSwitch({ kind: 'new' });
      return;
    }
    resetToNew();
  }

  function requestOpen(id: string) {
    if (mode === 'edit' && draft?.id === id && !hasUnsavedChanges) return;
    if (hasUnsavedChanges) {
      setPendingSwitch({ kind: 'open', id });
      return;
    }
    loadRecap(id);
  }

  function discardAndSwitch() {
    const next = pendingSwitch;
    setPendingSwitch(null);
    if (!next) return;
    if (next.kind === 'new') {
      resetToNew();
    } else {
      loadRecap(next.id);
    }
  }

  function generate() {
    const remembered = memory.trim();
    const title = composeTitle.trim();
    const subject = composeSubject.trim();

    if (!remembered) {
      setError('Write what you remember first.');
      return;
    }
    if (remembered.length > MAX_MEMORY) {
      setError('Memory must be 20,000 characters or fewer.');
      return;
    }
    if (!title) {
      setError('Add a title for this recap.');
      return;
    }
    if (title.length > MAX_TITLE) {
      setError('Title must be 120 characters or fewer.');
      return;
    }
    if (subject.length > MAX_SUBJECT) {
      setError('Subject must be 80 characters or fewer.');
      return;
    }

    let built:TestRecap;
    try {built=buildRecap(remembered,title,subject);}catch(e){setError(e instanceof Error?e.message:'Could not build a recap. Try shorter lines.');return;}
    setDraft(built);
    setOptionTexts(
      Object.fromEntries(built.questions.map((question) => [question.id, question.options.join('\n')])),
    );
    setDirty(true);
    setMode('edit');
    clearMessages();
  }

  function updateQuestion(index: number, patch: Partial<RecapQuestion>) {
    updateDraft((current) => ({
      ...current,
      questions: current.questions.map((question, position) =>
        position === index ? { ...question, ...patch } : question,
      ),
    }));
  }

  function changeAnswer(index: number, value: string) {
    const question = draft?.questions[index];
    if (!question) return;
    updateQuestion(index, {
      answer: value,
      checked: value === question.answer ? question.checked : false,
    });
  }

  function toggleChecked(index: number, checked: boolean) {
    const question = draft?.questions[index];
    if (!question || !question.answer.trim()) return;
    updateQuestion(index, { checked });
  }

  function addQuestion() {
    if (!draft || draft.questions.length >= MAX_QUESTIONS) return;
    const question = makeQuestion();
    setOptionTexts((current) => ({ ...current, [question.id]: '' }));
    updateDraft((current) => ({ ...current, questions: [...current.questions, question] }));
  }

  function removeQuestion(index: number) {
    updateDraft((current) => ({
      ...current,
      questions: current.questions.filter((_, position) => position !== index),
    }));
  }

  function normalizedDraft(current: TestRecap): TestRecap {
    return {
      ...current,
      title: current.title.trim(),
      subject: current.subject.trim(),
      questions: current.questions.map((question) => {
        const answer = question.answer.trim();
        return {
          ...question,
          prompt: question.prompt.trim(),
          answer,
          checked: answer ? question.checked : false,
          options: parseOptions(optionText(question, optionTexts)),
        };
      }),
    };
  }

  function saveRecap() {
    if (!draft) return;
    const title = draft.title.trim();
    if (!title) {
      setError('Add a title for this recap.');
      return;
    }
    if (title.length > MAX_TITLE) {
      setError('Title must be 120 characters or fewer.');
      return;
    }
    if (draft.subject.trim().length > MAX_SUBJECT) {
      setError('Subject must be 80 characters or fewer.');
      return;
    }
    if (draft.memory.length > MAX_MEMORY) {
      setError('Memory must be 20,000 characters or fewer.');
      return;
    }
    const alreadySaved = recaps.some((recap) => recap.id === draft.id);
    if (!alreadySaved && recaps.length >= MAX_RECAPS) {
      setError('This profile can save up to 100 recaps. Delete one before saving a new recap.');
      return;
    }
    if (draft.questions.length > MAX_QUESTIONS) {
      setError('A recap can have up to 60 questions. Remove a question before saving.');
      return;
    }
    const longNote = draft.notes.findIndex((note) => note.length > MAX_NOTE_LINE);
    if (longNote >= 0) {
      setError(`Note ${longNote + 1} must be 2,000 characters or fewer.`);
      return;
    }
    for (let index = 0; index < draft.questions.length; index += 1) {
      const question = draft.questions[index];
      if (!question.prompt.trim()) {
        setError(`Question ${index + 1} needs a question before saving.`);
        return;
      }
      if (question.prompt.length > MAX_QUESTION_TEXT) {
        setError(`Question ${index + 1} text must be 2,000 characters or fewer.`);
        return;
      }
      if (question.answer.length > MAX_QUESTION_TEXT) {
        setError(`Question ${index + 1} answer must be 2,000 characters or fewer.`);
        return;
      }
      const options = parseOptions(optionText(question, optionTexts));
      if (options.length > MAX_OPTIONS) {
        setError(`Question ${index + 1} can have up to 8 options.`);
        return;
      }
      if (options.some((option) => option.length > MAX_OPTION_LENGTH)) {
        setError('Each option must be 500 characters or fewer.');
        return;
      }
    }

    const saved = normalizedDraft(draft);
    try {
      onSave(saved);
    } catch (saveError) {
      const detail =
        saveError instanceof Error && saveError.message.trim() ? ` ${saveError.message.trim()}` : '';
      setError(`Could not save this recap. Your edits are still here.${detail}`);
      setStatus('');
      return;
    }

    setDraft(saved);
    setOptionTexts(
      Object.fromEntries(saved.questions.map((question) => [question.id, question.options.join('\n')])),
    );
    setDirty(false);
    setError('');
    setStatus(
      isGuest
        ? 'Saved for this guest session only — it will disappear when this session ends.'
        : 'Recap saved.',
    );
  }

  function startPractice() {
    if (!draft) return;
    const questions = draft.questions.filter((question) => question.prompt.trim());
    if (!questions.length) {
      setError('Add at least one question before practicing.');
      return;
    }
    attemptFinished.current = false;
    setAttemptQuestions(questions.map((question) => ({ ...question, options: [...question.options] })));
    setAnswers({});
    setResult(null);
    setMode('practice');
    clearMessages();
  }

  function finishPractice() {
    if (attemptFinished.current) return;
    attemptFinished.current = true;
    const rows: ResultRow[] = attemptQuestions.map((question) => {
      const given = (answers[question.id] ?? '').trim();
      const key = question.answer.trim();
      let verdict: ResultRow['verdict'] = 'unscored';
      if (question.checked && key && given) {
        verdict = compareRecapAnswer(question, given);
      }
      return {
        id: question.id,
        prompt: question.prompt,
        given,
        key,
        checked: question.checked,
        verdict,
      };
    });
    const compared = rows.filter((row) => row.verdict !== 'unscored');
    const matched = compared.filter((row) => row.verdict === 'match').length;
    const nextResult: AttemptResult = {
      rows,
      attempted: compared.length,
      matched,
      different: compared.length - matched,
      unscored: rows.length - compared.length,
    };
    setResult(nextResult);
    setMode('results');
    clearMessages();
    if (compared.length > 0) onAttempt(compared.length, matched);
  }

  function retakePractice() {
    attemptFinished.current = false;
    setAnswers({});
    setResult(null);
    setMode('practice');
    clearMessages();
  }

  function reviewAndEdit() {
    setMode('edit');
    setResult(null);
    setAnswers({});
    setAttemptQuestions([]);
    clearMessages();
  }

  function exportRecap() {
    if (!draft) return;
    const exportable = normalizedDraft(draft);
    downloadText(recapToText(exportable), `${slugify(draft.title || 'recap')}.txt`, 'text/plain');
  }

  function confirmDelete(recap: TestRecap) {
    onDelete(recap.id);
    setConfirmDeleteId(null);
    if (draft?.id === recap.id) resetToNew();
  }

  return (
    <section className="recaps" aria-labelledby="recaps-title">
      <header className="recaps-header">
        <p className="eyebrow">Recall practice</p>
        <h1 id="recaps-title">Test recaps</h1>
        <p className="recaps-intro">
          Student-made recap, not an official test. Check remembered questions and answers.
        </p>
      </header>

      {error ? (
        <p className="error-banner recaps-alert" role="alert">
          <AlertTriangle aria-hidden="true" size={17} />
          <span>{error}</span>
        </p>
      ) : null}

      {mode === 'practice' ? (
        <div className="recap-panel recap-practice">
          <p className="eyebrow">Answer from memory</p>
          <h2>Practice test</h2><StudyCountdown initialMinutes={15}/>
          <p>
            Answer from memory. Answer keys, notes and the saved recap list stay hidden until you
            finish.
          </p>
          <div className="recap-attempt-list">
            {attemptQuestions.map((question, index) => {
              const inputId = `recap-attempt-${question.id}`;
              return (
                <div className="recap-attempt-question" key={question.id}>
                  <h3>Question {index + 1}</h3>
                  <p className="recap-attempt-prompt">{question.prompt}</p>
                  {question.options.length>0&&<ul aria-label={`Choices for question ${index+1}`}>{question.options.map((option,i)=><li key={i}>{option}</li>)}</ul>}
                  <div className="field">
                    <label htmlFor={inputId}>Your answer to question {index + 1}</label>
                    <textarea
                      id={inputId}
                      rows={3}
                      value={answers[question.id] ?? ''}
                      onChange={(event) =>
                        setAnswers((current) => ({ ...current, [question.id]: event.target.value }))
                      }
                    />
                  </div>
                </div>
              );
            })}
          </div>
          <div className="recap-actions">
            <button type="button" className="primary" onClick={finishPractice}>
              <Check aria-hidden="true" size={18} />
              Finish practice
            </button>
            <button type="button" className="secondary" onClick={reviewAndEdit}>
              <ArrowLeft aria-hidden="true" size={18} />
              Back to recap
            </button>
          </div>
        </div>
      ) : null}

      {mode === 'results' && result ? (
        <div className="recap-panel recap-results">
          <p className="eyebrow">Recall check</p>
          <h2>Practice review</h2><p className="session-encouragement" role="status">{result.attempted?sessionEncouragement(result.attempted,result.matched):result.rows.some(r=>r.given.trim())?'You gave recall a try! 📚 Check the remembered answers with your notes before judging the result.':sessionEncouragement(0,0)}</p>
          {result.attempted > 0 ? (
            <div className="recap-result-summary">
              <strong>{result.different} to review</strong>
              <p>
                Compared {countLabel(result.attempted, 'checked answer', 'checked answers')}.{' '}
                {countLabel(result.matched, 'exact match', 'exact matches')}.
              </p>
            </div>
          ) : (
            <p className="status-banner">
              {attemptQuestions.some((question) => question.checked && question.answer.trim())
                ? 'Nothing was compared because no answers were entered.'
                : 'No checked answers to compare. Check an answer in review before practicing for a comparison.'}
            </p>
          )}
          <p className="recap-not-official">This is not an official grade.</p>
          {result.unscored > 0 ? (
            <p className="recap-unscored-count">Not compared: {result.unscored}.</p>
          ) : null}

          <ul className="recap-result-list">
            {result.rows.map((row, index) => (
              <li className="recap-result" key={row.id}>
                <div className="recap-result-heading">
                  <h3>Question {index + 1}</h3>
                  <span className={`recap-verdict recap-verdict-${row.verdict}`}>
                    {row.verdict === 'match'
                      ? 'Exact match'
                      : row.verdict === 'different'
                        ? 'Different from key'
                        : !row.checked
                          ? 'Not compared — answer not checked'
                          : !row.key
                            ? 'Not compared — no answer key'
                            : !row.given
                              ? 'Not compared — no answer entered'
                              : 'Not compared'}
                  </span>
                </div>
                <p className="recap-result-prompt">{row.prompt}</p>
                <p className="recap-result-line">{`Your answer: ${row.given || 'No answer entered.'}`}</p>
                <p className="recap-result-line recap-result-key">
                  {`Your key: ${row.key || 'No answer checked.'}`}
                </p>
              </li>
            ))}
          </ul>

          <p className="recap-not-official-note">
            Matches ignore letter case and extra spaces, and compare against the keys you marked as checked. Differences can
            be wording, so review them yourself.
          </p>
          <div className="recap-actions">
            <button type="button" className="primary" onClick={retakePractice}>
              <RotateCcw aria-hidden="true" size={18} />
              Retake practice
            </button>
            <button type="button" className="secondary" onClick={reviewAndEdit}>
              Review and edit
            </button>
          </div>
        </div>
      ) : null}

      {mode === 'edit' ? (
        <div className="recaps-layout" inert={pendingSwitch ? true : undefined}>
          <div className="recaps-main">
            {draft ? (
              <div className="recap-panel">
                <div className="recap-panel-heading">
                  <div>
                    <p className="eyebrow">Editable recap</p>
                    <h2>Review your recap</h2>
                  </div>
                  <span className="badge">
                    {countLabel(draft.questions.length, 'question', 'questions')}
                  </span>
                </div>

                <div className="recap-title-grid">
                  <div className="field">
                    <label htmlFor="recap-edit-title">Recap title</label>
                    <input
                      id="recap-edit-title"
                      maxLength={MAX_TITLE}
                      value={draft.title}
                      onChange={(event) =>
                        updateDraft((current) => ({ ...current, title: event.target.value }))
                      }
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="recap-edit-subject">Subject (optional)</label>
                    <input
                      id="recap-edit-subject"
                      maxLength={MAX_SUBJECT}
                      value={draft.subject}
                      onChange={(event) =>
                        updateDraft((current) => ({ ...current, subject: event.target.value }))
                      }
                    />
                  </div>
                </div>

                {draft.notes.length > 0 ? (
                  <section className="recap-source" aria-labelledby="recap-notes-heading">
                    <h3 id="recap-notes-heading">Notes kept from your writing</h3>
                    <p className="recap-source-hint">
                      These lines were not questions. They stay as notes for checking your answers.
                    </p>
                    <ul className="recap-notes">
                      {draft.notes.map((note, index) => (
                        <li key={`${index}-${note.slice(0, 24)}`}>{note}</li>
                      ))}
                    </ul>
                  </section>
                ) : null}

                {draft.questions.length === 0 ? (
                  <p className="recap-empty-questions">
                    {draft.notes.length > 0
                      ? 'No clear question found in what you remembered. Your lines are kept as notes above. Add a question when you are ready to practice.'
                      : 'No questions yet. Add one below, then check its answer against your notes.'}
                  </p>
                ) : null}

                <div className="recap-question-list">
                  {draft.questions.map((question, index) => {
                    const promptId = `recap-question-${question.id}`;
                    const answerId = `recap-answer-${question.id}`;
                    const optionsId = `recap-options-${question.id}`;
                    return (
                      <fieldset className="recap-question" key={question.id}>
                        <legend>Question {index + 1}</legend>
                        <div className="field">
                          <label htmlFor={promptId}>Question {index + 1} text</label>
                          <textarea
                            id={promptId}
                            rows={2}
                            maxLength={MAX_QUESTION_TEXT}
                            value={question.prompt}
                            onChange={(event) => updateQuestion(index, { prompt: event.target.value, checked:false })}
                          />
                        </div>
                        <div className="field">
                          <label htmlFor={answerId}>Question {index + 1} answer</label>
                          <textarea
                            id={answerId}
                            rows={2}
                            maxLength={MAX_QUESTION_TEXT}
                            value={question.answer}
                            onChange={(event) => changeAnswer(index, event.target.value)}
                          />
                        </div>
                        <label className="recap-check">
                          <input
                            type="checkbox"
                            aria-label={`I checked this answer with my notes for question ${index + 1}`}
                            checked={question.checked}
                            disabled={!question.answer.trim()}
                            onChange={(event) => toggleChecked(index, event.target.checked)}
                          />
                          <span>I checked this answer with my notes</span>
                        </label>
                        <small className="recap-check-hint">
                          {question.answer.trim()
                            ? 'Editing the question, choices or answer clears this check.'
                            : 'Write an answer first, then check it against your notes.'}
                        </small>
                        <div className="field recap-options-field">
                          <label htmlFor={optionsId}>Question {index + 1} options (one per line)</label>
                          <textarea
                            id={optionsId}
                            rows={3}
                            value={optionText(question, optionTexts)}
                            onChange={(event) => {
                              setOptionTexts((current) => ({
                                ...current,
                                [question.id]: event.target.value,
                              }));
                              setDirty(true);
                              setError('');
                              setStatus('');
                            }}
                            onBlur={(event) => {
                              updateQuestion(index, {
                                options: parseOptions(event.target.value), checked:false,
                              });
                            }}
                          />
                          <small>Optional. Up to 8 options, one per line, 500 characters each.</small>
                        </div>
                        <button
                          type="button"
                          className="quiet danger recap-remove"
                          onClick={() => removeQuestion(index)}
                        >
                          <Trash2 aria-hidden="true" size={16} />
                          Remove question {index + 1}
                        </button>
                      </fieldset>
                    );
                  })}
                </div>

                <button
                  type="button"
                  className="secondary recap-add"
                  onClick={addQuestion}
                  disabled={draft.questions.length >= MAX_QUESTIONS}
                >
                  <Plus aria-hidden="true" size={18} />
                  Add question
                </button>
                {draft.questions.length >= MAX_QUESTIONS ? (
                  <p className="field-hint">A recap can have up to 60 questions.</p>
                ) : null}

                <div className="recap-actions">
                  <button type="button" className="primary" onClick={saveRecap}>
                    <Check aria-hidden="true" size={18} />
                    Save recap
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={startPractice}
                    disabled={!practiceReady}
                  >
                    <FileText aria-hidden="true" size={18} />
                    Practice test
                  </button>
                  <button type="button" className="secondary" onClick={exportRecap}>
                    <Download aria-hidden="true" size={18} />
                    Download recap (.txt)
                  </button>
                </div>
                {!practiceReady ? (
                  <p className="field-hint">Add a question with a prompt to practice.</p>
                ) : null}
                <p className="recap-download-warning">
                  <AlertTriangle aria-hidden="true" size={15} />
                  Download is an unencrypted .txt file. It includes your answers.
                </p>
                {status ? (
                  <p className="status-banner recap-status" role="status">
                    {status}
                  </p>
                ) : null}
              </div>
            ) : (
              <div className="recap-panel recap-compose">
                <h2>Start a recap</h2>
                <p>
                  Write what you remember from class or your notes. Only the lines you write as
                  questions become practice cards; no AI is used.
                </p>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    generate();
                  }}
                >
                  <div className="field">
                    <label htmlFor="recap-memory">What do you remember?</label>
                    <textarea
                      id="recap-memory"
                      rows={8}
                      maxLength={MAX_MEMORY}
                      value={memory}
                      onChange={(event) => {
                        setMemory(event.target.value);
                        setError('');
                      }}
                      aria-describedby="recap-memory-hint"
                    />
                    <small id="recap-memory-hint">
                      One question per line, like Q: What is a cell? Answer: The basic unit of life.
                      Other lines are kept as notes.
                    </small>
                    <small className="recap-count">
                      {memory.length.toLocaleString()} / {MAX_MEMORY.toLocaleString()} characters
                    </small>
                  </div>
                  <div className="recap-title-grid">
                    <div className="field">
                      <label htmlFor="recap-title">Recap title</label>
                      <input
                        id="recap-title"
                        maxLength={MAX_TITLE}
                        value={composeTitle}
                        onChange={(event) => {
                          setComposeTitle(event.target.value);
                          setError('');
                        }}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="recap-subject">Subject (optional)</label>
                      <input
                        id="recap-subject"
                        maxLength={MAX_SUBJECT}
                        value={composeSubject}
                        onChange={(event) => {
                          setComposeSubject(event.target.value);
                          setError('');
                        }}
                      />
                    </div>
                  </div>
                  <button type="submit" className="primary">
                    Generate recap
                  </button>
                </form>
              </div>
            )}
          </div>

          <aside className="recaps-aside" aria-labelledby="saved-recaps-title">
            <div className="recaps-aside-heading">
              <h2 id="saved-recaps-title">Saved recaps</h2>
              <button type="button" className="primary recap-new" onClick={requestNew}>
                <Plus aria-hidden="true" size={17} />
                New recap
              </button>
            </div>
            {isGuest ? (
              <p className="recap-guest-note" role="note">
                Guest mode: saved recaps are temporary and disappear when this session ends.
              </p>
            ) : (
              <p className="recap-aside-hint">Open a recap to review it or practice again.</p>
            )}
            {recaps.length === 0 ? (
              <p className="recap-saved-empty">No saved recaps yet.</p>
            ) : (
              <ul className="recap-saved-list">
                {recaps.map((savedRecap) => (
                  <li className="recap-saved-item" key={savedRecap.id}>
                    <div className="recap-saved-copy">
                      <strong>{savedRecap.title}</strong>
                      <small>
                        {savedRecap.subject || 'No subject'} ·{' '}
                        {countLabel(savedRecap.questions.length, 'question', 'questions')}
                      </small>
                    </div>
                    <div className="recap-saved-actions">
                      <button
                        type="button"
                        className="secondary recap-small"
                        aria-label={`Open ${savedRecap.title}`}
                        onClick={() => requestOpen(savedRecap.id)}
                      >
                        Open
                      </button>
                      <button
                        type="button"
                        className="quiet danger recap-small"
                        aria-label={`Delete ${savedRecap.title}`}
                        onClick={() => setConfirmDeleteId(savedRecap.id)}
                      >
                        Delete
                      </button>
                    </div>
                    {confirmDeleteId === savedRecap.id ? (
                      <div className="recap-confirm" role="group" aria-label={`Delete ${savedRecap.title}?`}>
                        <p>Delete “{savedRecap.title}”? This cannot be undone.</p>
                        <div className="button-row">
                          <button
                            type="button"
                            className="danger-solid recap-small"
                            aria-label={`Confirm delete ${savedRecap.title}`}
                            onClick={() => confirmDelete(savedRecap)}
                          >
                            Confirm delete
                          </button>
                          <button
                            type="button"
                            className="quiet recap-small"
                            aria-label={`Cancel delete ${savedRecap.title}`}
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </aside>
        </div>
      ) : null}

      {pendingSwitch ? (
        <div className="recap-modal-backdrop">
          <div
            className="recap-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="recap-unsaved-title"
            onKeyDown={(event) => {
              if (event.key === 'Escape') setPendingSwitch(null);
            }}
          >
            <h2 id="recap-unsaved-title">Unsaved changes</h2>
            <p>
              Your edits are not saved yet. Discard them and switch recaps?
            </p>
            <div className="button-row">
              <button
                type="button"
                className="primary"
                onClick={() => setPendingSwitch(null)}
                autoFocus
              >
                Keep editing
              </button>
              <button type="button" className="secondary danger" onClick={discardAndSwitch}>
                Discard changes
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
