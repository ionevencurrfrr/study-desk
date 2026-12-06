import {useEffect, useMemo, useRef, useState} from 'react';
import {Search, Layers, HelpCircle, Swords, X} from 'lucide-react';
import {api} from './api';
import type {ScreenProps, StudySet, StudyCard} from './types';
import {errorText} from './types';

function audience(set: StudySet, userId: string) {
  if (set.ownerId === userId) return set.published ? 'Yours · published to class' : 'Yours · private';
  if (set.access === 'class') return `From ${set.owner?.displayName ?? 'your teacher'} · class`;
  if (set.access === 'shared') return `Shared by ${set.owner?.displayName ?? 'a friend'}`;
  if (set.access === 'parent') return 'Your child’s shared material';
  return set.access;
}

/** Approved study library (design 04): continue card, search, subject filter, mode chooser. */
export function StudyLibrary({user, onNavigate, focus}: ScreenProps) {
  const [sets, setSets] = useState<StudySet[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState(''), [subject, setSubject] = useState('All');
  const [chosen, setChosen] = useState<StudySet | null>(null);
  const [cards, setCards] = useState<{set: StudySet; cards: StudyCard[]; index: number; flipped: boolean} | null>(null);
  const dialog = useRef<HTMLDivElement>(null), opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    let alive = true;
    api<{items: StudySet[]}>('/sets').then((r) => {
      if (!alive) return;
      setSets(r.items);
      if (focus?.setId) setChosen(r.items.find((s) => s.id === focus.setId) ?? null);
    }).catch((e) => alive && setError(errorText(e, 'Could not load study sets.')));
    return () => { alive = false; };
  }, [focus?.setId]);
  useEffect(() => {
    if (!chosen) return;
    dialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [chosen]);
  function open(set: StudySet, el: HTMLElement) { opener.current = el; setChosen(set); }
  function close() { setChosen(null); opener.current?.focus(); }

  const recent = useMemo(() => [...(sets ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null, [sets]);
  const subjects = useMemo(() => ['All', ...[...new Set((sets ?? []).map((s) => s.subject).filter(Boolean))].sort()], [sets]);
  const visible = (sets ?? []).filter((s) => (subject === 'All' || s.subject === subject) && (!query.trim() || `${s.title} ${s.subject}`.toLowerCase().includes(query.trim().toLowerCase())));
  const canChallenge = user.role === 'student' && user.verified;

  async function flashcards(set: StudySet) {
    setChosen(null);
    try {
      const r = await api<{item: {cards: StudyCard[]}}>(`/sets/${set.id}/practice`, {mode: 'flashcards'});
      setCards({set, cards: r.item.cards, index: 0, flipped: false});
    } catch (e) { setError(errorText(e, 'Could not open flashcards.')); }
  }

  if (cards) {
    const card = cards.cards[cards.index];
    return (
      <section className="library" aria-labelledby="flash-title">
        <button className="quiet" onClick={() => setCards(null)}>← Back to library</button>
        <h1 id="flash-title">{cards.set.title}</h1>
        <p className="community-muted">Card {cards.index + 1} of {cards.cards.length} · flashcards aren’t scored</p>
        {card ? <button className="flashcard" aria-live="polite" onClick={() => setCards({...cards, flipped: !cards.flipped})}>
          <small>{cards.flipped ? 'ANSWER' : 'PROMPT'} · tap to flip</small>
          <strong>{cards.flipped ? card.answer : card.prompt}</strong>
        </button> : <p>This set has no cards yet.</p>}
        <div className="community-actions">
          <button className="secondary" disabled={cards.index === 0} onClick={() => setCards({...cards, index: cards.index - 1, flipped: false})}>Previous</button>
          <button className="primary" disabled={cards.index >= cards.cards.length - 1} onClick={() => setCards({...cards, index: cards.index + 1, flipped: false})}>Next card</button>
        </div>
      </section>
    );
  }

  return (
    <section className="library" aria-labelledby="library-title">
      <div className="library-head">
        <div><p className="today-crumb">Study</p><h1 id="library-title">Your study library.</h1><p className="community-muted">Your sets and the material your teachers and friends share with you.</p></div>
        <button className="secondary" onClick={() => onNavigate('sets')}>Make or manage sets</button>
      </div>
      {error && <p className="community-error" role="alert">{error}</p>}
      {!sets && !error && <p role="status">Loading your study sets…</p>}
      {recent && <article className="library-continue">
        <p className="today-kicker">CONTINUE STUDYING</p>
        <h2>{recent.title}</h2>
        <p>{[recent.subject, audience(recent, user.id), `${recent.cards.length} cards`].filter(Boolean).join(' · ')}</p>
        <button className="primary" onClick={(e) => open(recent, e.currentTarget)}>Choose how to study →</button>
      </article>}
      {sets && <>
        <div className="library-tools">
          <label className="library-search"><Search size={16} aria-hidden="true" /><span className="sr-only">Search study sets</span><input type="search" placeholder="Search your material" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search study sets" /></label>
          <div className="library-filters" role="group" aria-label="Filter by subject">
            {subjects.map((s) => <button key={s} className="library-chip" aria-pressed={subject === s} onClick={() => setSubject(s)}>{s}</button>)}
          </div>
        </div>
        {visible.length === 0 ? <div className="today-empty"><p>{sets.length ? 'No study sets match that search.' : 'No study sets yet. Make one from your notes, or ask your teacher to publish class material.'}</p></div> : (
          <ul className="library-list">
            {visible.map((s) => <li key={s.id}><button className="library-item" onClick={(e) => open(s, e.currentTarget)}>
              <span className="today-set-icon" aria-hidden="true">{s.subject.slice(0, 2) || 'Aa'}</span>
              <span><strong>{s.title}</strong><small>{[s.subject, audience(s, user.id), `${s.cards.length} cards`].filter(Boolean).join(' · ')}</small></span>
            </button></li>)}
          </ul>
        )}
      </>}
      {chosen && <div className="community-dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
        <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="mode-title" className="community-dialog library-modes">
          <button className="quiet library-close" aria-label="Close" onClick={close}><X size={18} /></button>
          <p className="today-kicker">{chosen.subject || 'STUDY SET'}</p>
          <h2 id="mode-title">How do you want to study {chosen.title}?</h2>
          <button className="library-mode" onClick={() => void flashcards(chosen)}><Layers size={20} aria-hidden="true" /><span><strong>Flashcards</strong><small>Flip through at your own pace. Not scored.</small></span></button>
          <button className="library-mode" disabled={chosen.cards.length === 0} onClick={() => onNavigate('quiz', {setId: chosen.id})}><HelpCircle size={20} aria-hidden="true" /><span><strong>Practice quiz</strong><small>One question at a time with checked answers. Practice, not a grade.</small></span></button>
          {canChallenge && <button className="library-mode" onClick={() => onNavigate('challenges', {setId: chosen.id})}><Swords size={20} aria-hidden="true" /><span><strong>Friend challenge</strong><small>Same questions, your own pace. Friends must also be able to open this set.</small></span></button>}
        </div>
      </div>}
    </section>
  );
}
