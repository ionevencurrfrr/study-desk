import {useEffect, useRef, useState, type FormEvent} from 'react';
import {Lightbulb, Check, X} from 'lucide-react';
import {api} from './api';
import type {ScreenProps, PracticeQuestion, PracticeResultRow} from './types';
import {errorText} from './types';

interface Start {attemptId: string; title: string; total: number; questions: PracticeQuestion[]; disclaimer: string}
interface CheckResult {questionId: string; yourAnswer: string; correctAnswer: string; correct: boolean}
interface Report {score: {correct: number; total: number; percent: number}; results: PracticeResultRow[]; hintsUsed: number; disclaimer: string}
interface ReviewItem {prompt: string; answer: string}

/**
 * Approved practice quiz (design 05): one question at a time, optional hint,
 * server-checked feedback (first answer is final), honest recap and a review
 * round of missed items. Scores are recorded by the server as practice,
 * never as grades.
 */
export function PracticeQuiz({onNavigate, focus}: ScreenProps) {
  const setId = focus?.setId;
  const [start, setStart] = useState<Start | null>(null);
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState('');
  const [checks, setChecks] = useState<Record<string, CheckResult>>({});
  const [hints, setHints] = useState<Record<string, string>>({});
  const [report, setReport] = useState<Report | null>(null);
  const [review, setReview] = useState<{items: ReviewItem[]; index: number; shown: boolean; got: number} | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!setId) return;
    let alive = true;
    api<{item: Start}>(`/sets/${setId}/practice`, {mode: 'quiz'}).then((r) => alive && setStart(r.item)).catch((e) => alive && setError(errorText(e, 'Could not start practice.')));
    return () => { alive = false; };
  }, [setId]);
  useEffect(() => { heading.current?.focus(); }, [index, report]);

  if (!setId) return <section className="quiz"><h1>Practice quiz</h1><p>Choose a set in your study library first.</p><button className="primary" onClick={() => onNavigate('library')}>Open study library</button></section>;
  if (error && !start) return <section className="quiz"><h1>Practice quiz</h1><p className="community-error" role="alert">{error}</p><button className="secondary" onClick={() => onNavigate('library')}>Back to library</button></section>;
  if (!start) return <section className="quiz"><p role="status">Preparing your questions…</p></section>;

  const q = start.questions[index];
  const checked = q ? checks[q.id] : undefined;
  async function check(e?: FormEvent) {
    e?.preventDefault();
    if (!q || checked || busy) return;
    if (!answer.trim()) { setError('Choose or type an answer first.'); return; }
    setBusy(true); setError('');
    try {
      const r = await api<{item: CheckResult}>(`/practice/${start!.attemptId}/check`, {questionId: q.id, answer});
      setChecks((c) => ({...c, [q.id]: r.item}));
    } catch (err) { setError(errorText(err, 'Could not check that answer.')); } finally { setBusy(false); }
  }
  async function hint() {
    if (!q || hints[q.id] || checked) return;
    try { const r = await api<{item: {hint: string}}>(`/practice/${start!.attemptId}/hint`, {questionId: q.id}); setHints((h) => ({...h, [q.id]: r.item.hint})); }
    catch (err) { setError(errorText(err, 'No hint available.')); }
  }
  async function next() {
    setError('');
    if (index < start!.questions.length - 1) { setIndex(index + 1); setAnswer(''); return; }
    setBusy(true);
    try {
      const answers = Object.fromEntries(start!.questions.map((x) => [x.id, checks[x.id]?.yourAnswer ?? '']));
      const r = await api<{item: Report}>(`/practice/${start!.attemptId}/submit`, {answers});
      setReport(r.item);
    } catch (err) { setError(errorText(err, 'Could not finish this practice.')); } finally { setBusy(false); }
  }

  if (review) {
    const item = review.items[review.index];
    return <section className="quiz" aria-labelledby="quiz-q">
      <p className="quiz-meta">REVIEW ROUND · {Math.min(review.index + 1, review.items.length)} of {review.items.length} · not saved</p>
      {item ? <>
        <h1 id="quiz-q" ref={heading} tabIndex={-1}>{item.prompt}</h1>
        {review.shown ? <div className="quiz-feedback"><p><strong>Answer:</strong> {item.answer}</p>
          <div className="community-actions"><button className="primary" onClick={() => setReview({...review, index: review.index + 1, shown: false, got: review.got + 1})}>I remembered it</button><button className="secondary" onClick={() => setReview({...review, index: review.index + 1, shown: false})}>Still learning</button></div></div>
          : <button className="primary" onClick={() => setReview({...review, shown: true})}>Show answer</button>}
      </> : <><h1 id="quiz-q" ref={heading} tabIndex={-1}>Review done.</h1><p>You remembered {review.got} of {review.items.length} on review. Nothing from this round is saved.</p>
        <div className="community-actions"><button className="primary" onClick={() => onNavigate('library')}>Back to library</button><button className="secondary" onClick={() => setReview(null)}>See recap</button></div></>}
    </section>;
  }

  if (report) {
    const missed = report.results.filter((r) => !r.correct);
    return <section className="quiz" aria-labelledby="quiz-recap">
      <p className="quiz-meta">{start.title.toUpperCase()} · RECAP</p>
      <h1 id="quiz-recap" ref={heading} tabIndex={-1}>{missed.length === 0 ? 'All correct. Nice work.' : `${report.score.correct} of ${report.score.total} right.`}</h1>
      <p className="community-muted">Hints used: {report.hintsUsed}. {report.disclaimer}</p>
      {missed.length > 0 && <><h2>Worth another look</h2><ul className="quiz-missed">{missed.map((m) => <li key={m.questionId}><strong>{m.prompt}</strong><span>You answered “{m.yourAnswer || '—'}”. Answer: {m.correctAnswer}</span></li>)}</ul></>}
      <div className="community-actions">
        {missed.length > 0 && <button className="primary" onClick={() => setReview({items: missed.map((m) => ({prompt: m.prompt, answer: m.correctAnswer})), index: 0, shown: false, got: 0})}>Review missed ({missed.length})</button>}
        <button className="secondary" onClick={() => onNavigate('library')}>Back to library</button>
      </div>
    </section>;
  }

  return <section className="quiz" aria-labelledby="quiz-q">
    <div className="quiz-top"><p className="quiz-meta">{start.title.toUpperCase()} · QUESTION {index + 1} OF {start.total}</p><button className="quiet" onClick={() => onNavigate('library')}>Exit</button></div>
    <div className="study-setup-steps quiz-steps" aria-hidden="true">{start.questions.map((x, i) => <span key={x.id} className={i <= index ? 'filled' : ''} />)}</div>
    <h1 id="quiz-q" ref={heading} tabIndex={-1}>{q.prompt}</h1>
    {error && <p className="community-error" role="alert">{error}</p>}
    <form onSubmit={check}>
      {q.options ? <div className="quiz-options" role="radiogroup" aria-label="Answer choices">
        {q.options.map((o) => {
          const state = checked ? (o === checked.correctAnswer || (checked.correct && o === checked.yourAnswer) ? 'right' : o === checked.yourAnswer ? 'wrong' : '') : '';
          return <button type="button" key={o} role="radio" aria-checked={answer === o} disabled={Boolean(checked)} className={`quiz-option ${state}`} onClick={() => setAnswer(o)}>{o}</button>;
        })}
      </div> : <><label htmlFor="quiz-answer">Your answer</label><input id="quiz-answer" value={answer} disabled={Boolean(checked)} onChange={(e) => setAnswer(e.target.value)} maxLength={2000} /></>}
      {hints[q.id] && <p className="quiz-hint"><Lightbulb size={16} aria-hidden="true" /> {hints[q.id]}</p>}
      {!checked && <div className="community-actions"><button className="primary" disabled={busy}>{busy ? 'Checking…' : 'Check answer'}</button><button type="button" className="quiet" disabled={Boolean(hints[q.id])} onClick={() => void hint()}><Lightbulb size={16} aria-hidden="true" />Hint</button></div>}
    </form>
    {checked && <div className={`quiz-feedback ${checked.correct ? 'is-right' : 'is-wrong'}`} role="status">
      <p className="quiz-verdict">{checked.correct ? <><Check size={18} aria-hidden="true" /> Correct.</> : <><X size={18} aria-hidden="true" /> Not quite.</>}</p>
      {!checked.correct && <p>You chose “{checked.yourAnswer}”. The answer is <strong>{checked.correctAnswer}</strong>.</p>}
      <p className="quiz-cue"><strong>Memory cue:</strong> {q.prompt} → {checked.correctAnswer}</p>
      <button className="primary" disabled={busy} onClick={() => void next()}>{index < start.questions.length - 1 ? 'Next question →' : busy ? 'Finishing…' : 'See recap'}</button>
    </div>}
    <p className="community-muted quiz-note">{start.disclaimer}</p>
  </section>;
}
