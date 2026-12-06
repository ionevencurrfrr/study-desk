import {useEffect, useRef, useState} from 'react';
import {api} from './api';
import type {ScreenProps} from './types';
import {errorText} from './types';

interface QuizSet {id: string; title: string; subject: string; className: string | null; cards: {id: string; prompt: string; answer: string}[]; keyLabel: string; notice: string}
type Rating = 'got' | 'again';
interface Round {label: string; cards: QuizSet['cards']; index: number; revealed: boolean; ledger: Record<string, Rating>}

/**
 * Approved parent-led oral practice (design 14): the parent reads a prompt,
 * the child answers aloud, the parent reveals the teacher-released sample
 * answer and rates Got it / Practice again, then explicitly continues. One
 * ledger per round; changing a rating replaces it. Recap shows the parent's
 * ratings, never a percentage or grade. Ratings stay on this page.
 */
export function FamilyPractice({onNavigate, focus}: ScreenProps) {
  const [set, setSet] = useState<QuizSet | null>(null);
  const [round, setRound] = useState<Round | null>(null);
  const [finished, setFinished] = useState<Round[]>([]);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!focus?.childId || !focus?.setId) return;
    api<{item: QuizSet}>(`/family/children/${focus.childId}/quiz-sets/${focus.setId}`)
      .then((r) => { setSet(r.item); setRound({label: 'Round 1', cards: r.item.cards, index: 0, revealed: false, ledger: {}}); })
      .catch((e) => setError(errorText(e, 'This practice set is not available.')));
  }, [focus?.childId, focus?.setId]);
  useEffect(() => { heading.current?.focus(); }, [round?.index, round?.label, finished.length]);

  if (!focus?.childId || !focus?.setId) return <section className="quiz"><h1>Practice together</h1><p>Choose a teacher-shared set from your family home.</p><button className="primary" onClick={() => onNavigate('home')}>Family home</button></section>;
  if (error) return <section className="quiz"><h1>Practice together</h1><p className="community-error" role="alert">{error}</p><p>Practice needs a current approved family link and a teacher-released set.</p><button className="secondary" onClick={() => onNavigate('home')}>Back to family home</button></section>;
  if (!set || !round) return <section className="quiz"><p role="status">Opening the practice set…</p></section>;

  const card = round.cards[round.index];
  const rating = card ? round.ledger[card.id] : undefined;
  const done = round.index >= round.cards.length;
  const rate = (r: Rating) => setRound({...round, ledger: {...round.ledger, [card.id]: r}});
  const next = () => setRound({...round, index: round.index + 1, revealed: false});

  if (done) {
    const again = round.cards.filter((c) => round.ledger[c.id] === 'again');
    const got = round.cards.length - again.length;
    return <section className="quiz family-recap" aria-labelledby="fam-recap">
      <p className="quiz-meta">{set.title.toUpperCase()} · {round.label.toUpperCase()} RECAP</p>
      <h1 id="fam-recap" ref={heading} tabIndex={-1}>{again.length === 0 ? 'Every prompt: Got it.' : 'Nice practice together.'}</h1>
      <p>Your ratings: <strong>{got} Got it</strong> · <strong>{again.length} Practice again</strong>.</p>
      {again.length > 0 && <><h2>To practice again</h2><ul className="quiz-missed">{again.map((c) => <li key={c.id}><strong>{c.prompt}</strong><span>{c.answer}</span></li>)}</ul></>}
      {finished.length > 0 && <p className="community-muted">Earlier rounds: {finished.map((f) => `${f.label}: ${f.cards.length - Object.values(f.ledger).filter((v) => v === 'again').length} Got it`).join(' · ')}</p>}
      <p className="community-muted">These are your ratings from talking it through, not a score or a grade. They stay on this page and aren’t sent to the teacher, and practicing doesn’t complete an assignment.</p>
      <div className="community-actions">
        {again.length > 0 && <button className="primary" onClick={() => { setFinished([...finished, round]); setRound({label: `Retry round ${finished.length + 1}`, cards: again, index: 0, revealed: false, ledger: {}}); }}>Practice the {again.length} again</button>}
        <button className="secondary" onClick={() => onNavigate('home')}>Back to family home</button>
      </div>
    </section>;
  }
  return <section className="quiz family-practice" aria-labelledby="fam-q">
    <div className="quiz-top"><p className="quiz-meta">{set.title.toUpperCase()} · {round.label.toUpperCase()} · PROMPT {round.index + 1} OF {round.cards.length}</p><button className="quiet" onClick={() => onNavigate('home')}>Exit</button></div>
    <p className="community-muted">Read this aloud. Give time to think before revealing.</p>
    <h1 id="fam-q" ref={heading} tabIndex={-1}>{card.prompt}</h1>
    {!round.revealed ? <button className="primary" onClick={() => setRound({...round, revealed: true})}>Reveal sample answer</button> : <div className="quiz-feedback">
      <p className="today-kicker">{set.keyLabel || 'TEACHER-RELEASED SAMPLE ANSWER'}</p>
      <p className="family-answer">{card.answer || 'No sample answer was released for this prompt — talk it through together.'}</p>
      <div className="family-rate" role="radiogroup" aria-label="How did it go?">
        <button role="radio" aria-checked={rating === 'got'} className="quiz-option" onClick={() => rate('got')}>Got it</button>
        <button role="radio" aria-checked={rating === 'again'} className="quiz-option" onClick={() => rate('again')}>Practice again</button>
      </div>
      <button className="primary" disabled={!rating} onClick={next}>{round.index === round.cards.length - 1 ? 'See recap' : 'Next prompt →'}</button>
    </div>}
    <p className="community-muted quiz-note">{set.notice}</p>
  </section>;
}
