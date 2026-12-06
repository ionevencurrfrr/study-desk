import {useEffect, useRef, useState} from 'react';
import {Sparkles, ArrowLeft, ArrowRight} from 'lucide-react';
import {api} from './api';
import {useBrand} from '../brand/brand';

export interface StudyNeeds {subjects: string[]; difficulties: string[]; starts: string[]; status: 'completed' | 'skipped'; updatedAt: string}
interface StudyNeedsResponse {item: StudyNeeds | null; options: {subjects: string[]; difficulties: string[]; starts: string[]}; notice: string}

const GLYPHS: Record<string, [string, string]> = {
  Math: ['+', '#dce9ff'], Science: ['Sc', '#e1edda'], English: ['Aa', '#ffdcd0'], History: ['H', '#ffedba'], Languages: ['á', '#e7defb'], 'Something else': ['…', '#ecece4'],
  'Knowing where to start': ['↗', '#ffedba'], 'Remembering things': ['↻', '#e7defb'], 'Understanding ideas': ['?', '#dce9ff'], 'Using what I learned': ['≠', '#ffdcd0'], 'Staying focused': ['◎', '#e1edda'], 'Not sure yet': ['…', '#ecece4'],
  'Short steps': ['1·2', '#ffedba'], 'Real examples': ['↗', '#dce9ff'], 'Practice questions': ['?', '#e7defb'], Flashcards: ['▤', '#ffdcd0'], 'Talking it through': ['··', '#e1edda'], 'Let me explore': ['✦', '#ecece4']
};
const STEPS = [
  {key: 'subjects', title: 'What subjects would you like help with?', description: 'Pick any. We’ll suggest a place to start.'},
  {key: 'difficulties', title: 'What makes studying difficult?', description: 'Everyone gets stuck somewhere. Pick any that sound familiar.'},
  {key: 'starts', title: 'What helps things click?', description: 'Choose what you’d like to try. You aren’t locked into one way of learning.'}
] as const;
type StepKey = typeof STEPS[number]['key'];

/**
 * Approved three-question optional student setup (design 02), saved privately
 * through PUT /api/me/study-needs. Back keeps choices; "Skip this question"
 * clears only the current answer. Nothing here is a diagnosis.
 */
export function StudyNeedsSetup({onDone, onCancel}: {onDone: (needs: StudyNeeds | null) => void; onCancel: () => void}) {
  const brand = useBrand();
  const [data, setData] = useState<StudyNeedsResponse | null>(null);
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<StepKey, string[]>>({subjects: [], difficulties: [], starts: []});
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  useEffect(() => {
    api<StudyNeedsResponse>('/me/study-needs').then((r) => {
      if (!alive.current) return;
      setData(r);
      if (r.item && r.item.status === 'completed') setAnswers({subjects: r.item.subjects, difficulties: r.item.difficulties, starts: r.item.starts});
    }).catch((e) => alive.current && setError(e instanceof Error ? e.message : 'Could not load your study setup.'));
  }, []);
  useEffect(() => { heading.current?.focus(); }, [index]);

  const step = STEPS[index];
  const choices = data?.options[step.key] ?? [];
  const toggle = (label: string) => setAnswers((a) => ({...a, [step.key]: a[step.key].includes(label) ? a[step.key].filter((x) => x !== label) : [...a[step.key], label]}));
  async function save(next: Record<StepKey, string[]>) {
    setBusy(true); setError('');
    try {
      const r = await api<{item: StudyNeeds}>('/me/study-needs', {...next, status: 'completed'}, 'PUT');
      if (alive.current) onDone(r.item);
    } catch (e) { if (alive.current) setError(e instanceof Error ? e.message : 'Could not save your choices.'); } finally { if (alive.current) setBusy(false); }
  }
  function advance(next = answers) { if (index < STEPS.length - 1) setIndex(index + 1); else void save(next); }
  function skip() { const next = {...answers, [step.key]: []}; setAnswers(next); advance(next); }

  return (
    <section className="study-setup" aria-labelledby="study-setup-question">
      <div className="study-setup-top"><span>{brand.productName}</span><span className="community-muted">{index + 1} of 3 · all optional</span></div>
      <div className="study-setup-steps" aria-hidden="true">{STEPS.map((s, i) => <span key={s.key} className={i <= index ? 'filled' : ''} />)}</div>
      <p className="study-setup-eyebrow"><Sparkles size={14} aria-hidden="true" /> LET’S MAKE THIS YOURS</p>
      <h1 id="study-setup-question" ref={heading} tabIndex={-1}>{step.title}</h1>
      <p className="community-muted">{step.description}</p>
      {error && <p className="community-error" role="alert">{error}</p>}
      {!data && !error && <p role="status">Loading your choices…</p>}
      <div className="study-setup-options">
        {choices.map((label) => {
          const [glyph, tint] = GLYPHS[label] ?? ['•', '#ecece4'];
          const on = answers[step.key].includes(label);
          return <button key={label} type="button" className="study-setup-option" aria-pressed={on} onClick={() => toggle(label)}>
            <span className="study-setup-glyph" style={{background: tint}} aria-hidden="true">{glyph}</span><b>{label}</b><span className="study-setup-check" aria-hidden="true">{on ? '✓' : ''}</span>
          </button>;
        })}
      </div>
      <button className="primary study-setup-continue" disabled={busy || !data} onClick={() => advance()}>{busy ? 'Saving…' : index === STEPS.length - 1 ? 'Finish setup' : 'Continue'} <ArrowRight size={16} aria-hidden="true" /></button>
      <div className="study-setup-actions">
        <button className="quiet" disabled={index === 0 || busy} onClick={() => setIndex(index - 1)}><ArrowLeft size={16} aria-hidden="true" />Back</button>
        <button className="quiet" disabled={busy || !data} onClick={skip}>Skip this question</button>
        <button className="quiet" disabled={busy} onClick={onCancel}>Not now</button>
      </div>
      <p className="community-muted study-setup-note">{data?.notice ?? 'Private to you.'} You can change these choices later in My account.</p>
    </section>
  );
}

/** Today-screen invitation shown to a student who hasn't answered or skipped setup. */
export function StudyNeedsCard({onStart}: {onStart: () => void}) {
  const [state, setState] = useState<'loading' | 'show' | 'hidden'>('loading');
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    api<StudyNeedsResponse>('/me/study-needs').then((r) => alive && setState(r.item ? 'hidden' : 'show')).catch(() => alive && setState('hidden'));
    return () => { alive = false; };
  }, []);
  if (state !== 'show') return null;
  async function notNow() {
    try { await api('/me/study-needs', {status: 'skipped'}, 'PUT'); setState('hidden'); } catch (e) { setError(e instanceof Error ? e.message : 'Could not save.'); }
  }
  return (
    <section className="community-card study-needs-card" aria-labelledby="study-needs-card-title">
      <p className="community-eyebrow">OPTIONAL · 3 QUICK QUESTIONS</p>
      <h2 id="study-needs-card-title">Make this space yours.</h2>
      <p>Tell us which subjects you want help with and what helps things click. Only you can see your answers.</p>
      {error && <p className="community-error" role="alert">{error}</p>}
      <div className="community-actions"><button className="primary" onClick={onStart}>Start setup</button><button className="quiet" onClick={() => void notNow()}>Not now</button></div>
    </section>
  );
}

/** Small summary for My account with an edit entry point. */
export function StudyNeedsSummary({onEdit}: {onEdit: () => void}) {
  const [data, setData] = useState<StudyNeedsResponse | null>(null);
  useEffect(() => { let alive = true; api<StudyNeedsResponse>('/me/study-needs').then((r) => alive && setData(r)).catch(() => {}); return () => { alive = false; }; }, []);
  const item = data?.item;
  const list = item && item.status === 'completed' ? [...item.subjects, ...item.difficulties, ...item.starts] : [];
  return (
    <section className="community-card" aria-labelledby="study-needs-summary-title">
      <h2 id="study-needs-summary-title">Study preferences</h2>
      <p>{list.length ? list.join(' · ') : item?.status === 'skipped' ? 'You skipped the optional setup.' : 'Not set up yet.'}</p>
      <p className="community-muted">Private to you — teachers, parents and staff can’t see these.</p>
      <button className="secondary" onClick={onEdit}>{list.length ? 'Edit study preferences' : 'Set up study preferences'}</button>
    </section>
  );
}
