import {useEffect, useState, type FormEvent} from 'react';
import {Swords} from 'lucide-react';
import {api} from './api';
import type {ScreenProps, ChallengeView, StudySet, PeerSummary} from './types';
import {errorText} from './types';

function stateOf(c: ChallengeView, me: string) {
  if (c.status === 'pending') return c.opponent.id === me ? 'invited' : 'sent';
  if (c.status === 'active') return c.yourResponse ? 'waiting' : 'your-turn';
  return c.status;
}
const LABEL: Record<string, string> = {invited: 'Invitation for you', sent: 'Waiting for them to accept', 'your-turn': 'Your turn', waiting: 'Waiting for their turn', completed: 'Finished', declined: 'Declined', cancelled: 'Cancelled', expired: 'Expired'};

/**
 * Approved asynchronous head-to-head practice (design 06): invite, pending,
 * own-turn-complete/waiting and completed states from the real challenge API.
 * Opponent scores are released by the server only after both turns; only the
 * aggregate opponent score is shown, never their individual mistakes.
 */
export function HeadToHead({user, onNavigate, focus}: ScreenProps) {
  const [items, setItems] = useState<ChallengeView[] | null>(null);
  const [friends, setFriends] = useState<PeerSummary[]>([]), [sets, setSets] = useState<StudySet[]>([]);
  const [openId, setOpenId] = useState<string | null>(focus?.challengeId ?? null);
  const [detail, setDetail] = useState<ChallengeView | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [form, setForm] = useState({setId: focus?.setId ?? '', opponentId: '', questionCount: '5'});
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState('');
  async function load() {
    try {
      const [c, p, s] = await Promise.all([api<{items: ChallengeView[]}>('/challenges?box=all'), api<{items: PeerSummary[]}>('/peers').catch(() => ({items: []})), api<{items: StudySet[]}>('/sets').catch(() => ({items: []}))]);
      setItems(c.items); setFriends(p.items); setSets(s.items.filter((x) => x.cards.length > 0));
    } catch (e) { setError(errorText(e, 'Could not load challenges.')); }
  }
  useEffect(() => { void load(); }, []);
  useEffect(() => {
    if (!openId) { setDetail(null); return; }
    let alive = true;
    api<{item: ChallengeView}>(`/challenges/${openId}`).then((r) => alive && setDetail(r.item)).catch((e) => alive && setError(errorText(e, 'Could not open that challenge.')));
    return () => { alive = false; };
  }, [openId]);

  async function act(path: string, body: unknown, ok: string) {
    setBusy(path); setError(''); setNotice('');
    try { const r = await api<{item: ChallengeView}>(path, body); setNotice(ok); if (r.item) { setDetail(r.item); setOpenId(r.item.id); } await load(); }
    catch (e) { setError(errorText(e, 'That did not work.')); } finally { setBusy(''); }
  }
  async function invite(e: FormEvent) {
    e.preventDefault();
    if (!form.setId || !form.opponentId) { setError('Choose a friend and a study set.'); return; }
    await act('/challenges', {setId: form.setId, opponentId: form.opponentId, questionCount: Number(form.questionCount)}, 'Invitation sent. They answer the same questions at their own pace.');
    setAnswers({});
  }

  if (!user.verified) return <section className="h2h"><h1>Head-to-head practice</h1><p>Challenges unlock once your account and a class membership are approved.</p></section>;

  if (detail) {
    const s = stateOf(detail, user.id), other = detail.creator.id === user.id ? detail.opponent : detail.creator;
    return <section className="h2h" aria-labelledby="h2h-detail">
      <button className="quiet" onClick={() => { setOpenId(null); setAnswers({}); }}>← All challenges</button>
      <p className="today-kicker">{detail.set.title} · {detail.total} questions · {LABEL[s]}</p>
      <h1 id="h2h-detail">You vs {other.displayName}</h1>
      {error && <p className="community-error" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {s === 'invited' && <div className="community-actions"><button className="primary" disabled={Boolean(busy)} onClick={() => void act(`/challenges/${detail.id}/accept`, {}, 'Accepted. Answer when you are ready.')}>Accept challenge</button><button className="secondary" disabled={Boolean(busy)} onClick={() => void act(`/challenges/${detail.id}/decline`, {}, 'Declined.')}>Decline</button></div>}
      {s === 'sent' && <><p>{other.displayName} hasn’t accepted yet. Invitations expire after 7 days.</p><button className="secondary" disabled={Boolean(busy)} onClick={() => void act(`/challenges/${detail.id}/cancel`, {}, 'Challenge cancelled.')}>Cancel invitation</button></>}
      {s === 'your-turn' && <form className="h2h-play" onSubmit={(e) => { e.preventDefault(); void act(`/challenges/${detail.id}/answers`, {answers}, 'Your turn is in. Scores appear when both of you finish.'); }}>
        {detail.questions.map((q, i) => <fieldset key={q.id} className="h2h-q"><legend>{i + 1}. {q.prompt}</legend>
          {q.options ? q.options.map((o) => <label key={o} className="community-check"><input type="radio" name={q.id} checked={answers[q.id] === o} onChange={() => setAnswers({...answers, [q.id]: o})} />{o}</label>)
            : <input aria-label={`Answer for ${q.prompt}`} value={answers[q.id] ?? ''} onChange={(e) => setAnswers({...answers, [q.id]: e.target.value})} />}
        </fieldset>)}
        <button className="primary" disabled={Boolean(busy) || detail.questions.some((q) => !(answers[q.id] ?? '').trim())}>Submit my answers</button>
        <p className="community-muted">One submission. No speed scoring — take your time.</p>
      </form>}
      {s === 'waiting' && detail.yourResponse && <div className="h2h-score"><p>Your turn is done: <strong>{detail.yourResponse.correct} of {detail.yourResponse.total}</strong>.</p><p>{other.displayName}’s score stays hidden until they finish too.</p></div>}
      {s === 'completed' && detail.yourResponse && <div className="h2h-result">
        <div className="h2h-scores"><div><small>You</small><strong>{detail.yourResponse.correct}/{detail.yourResponse.total}</strong></div><span>vs</span><div><small>{other.displayName}</small><strong>{detail.opponentScore ? `${detail.opponentScore.correct}/${detail.opponentScore.total}` : '—'}</strong></div></div>
        <p className="h2h-verdict">{detail.result?.tied ? 'A tie — nice work, both of you.' : detail.result?.winnerId === user.id ? 'You came out ahead this time.' : `${other.displayName} came out ahead this time.`}</p>
        <h2>Your answers</h2><ul className="quiz-missed">{detail.yourResponse.results.map((r) => <li key={r.questionId}><strong>{r.correct ? '✓' : '✗'} {r.prompt}</strong><span>{r.correct ? r.yourAnswer : `You: “${r.yourAnswer}” · Answer: ${r.correctAnswer}`}</span></li>)}</ul>
        <p className="community-muted">Only the overall score is shared between you. Your individual mistakes stay private.</p>
      </div>}
      <p className="community-muted">{detail.disclaimer}</p>
    </section>;
  }

  const groups = (items ?? []).map((c) => ({c, s: stateOf(c, user.id)}));
  return <section className="h2h" aria-labelledby="h2h-title">
    <p className="today-crumb">Study / Head-to-head</p>
    <h1 id="h2h-title">Better with a buddy.</h1>
    <p className="community-muted">Same questions, your own pace. An invitation, not a live match.</p>
    {error && <p className="community-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <form className="community-card h2h-invite" onSubmit={invite} aria-label="Invite a friend">
      <h2>Invite a friend</h2>
      {friends.length === 0 ? <p>Add a friend first — challenges are only between mutually accepted friends. <button type="button" className="quiet" onClick={() => onNavigate('peers')}>Find friends</button></p> : <>
        <label htmlFor="h2h-friend">Friend</label><select id="h2h-friend" value={form.opponentId} onChange={(e) => setForm({...form, opponentId: e.target.value})}><option value="">Choose a friend</option>{friends.map((f) => <option key={f.id} value={f.id}>{f.displayName}</option>)}</select>
        <label htmlFor="h2h-set">Study set</label><select id="h2h-set" value={form.setId} onChange={(e) => setForm({...form, setId: e.target.value})}><option value="">Choose a set</option>{sets.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</select>
        <label htmlFor="h2h-count">Questions</label><select id="h2h-count" value={form.questionCount} onChange={(e) => setForm({...form, questionCount: e.target.value})}>{['3', '5', '10'].map((n) => <option key={n}>{n}</option>)}</select>
        <button className="primary" disabled={Boolean(busy)}><Swords size={16} aria-hidden="true" />Send challenge</button>
        <p className="community-muted">Your friend must also be able to open the set.</p>
      </>}
    </form>
    <h2>Your challenges</h2>
    {!items ? <p role="status">Loading…</p> : groups.length === 0 ? <p className="community-muted">No challenges yet.</p> : <ul className="h2h-list">
      {groups.map(({c, s}) => { const other = c.creator.id === user.id ? c.opponent : c.creator; return <li key={c.id}><button className="library-item" onClick={() => setOpenId(c.id)}>
        <span className="today-vs"><span>{other.displayName.slice(0, 1)}</span></span>
        <span><strong>{c.set.title} · vs {other.displayName}</strong><small>{LABEL[s]}</small></span>
      </button></li>; })}
    </ul>}
  </section>;
}
