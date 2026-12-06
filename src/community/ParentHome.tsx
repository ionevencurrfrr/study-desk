import {useEffect, useRef, useState} from 'react';
import {X} from 'lucide-react';
import {api, type Viewer} from './api';
import {SchoolAnnouncements} from './SchoolAnnouncements';
import {useBrand} from '../brand/brand';
import type {ScreenProps} from './types';
import {errorText} from './types';
import {dueLabel} from './today-time';

interface ChildLink {linkId: string; linkedAt: string; child: Viewer}
interface FamilyLink {id: string; status: 'pending' | 'approved' | 'revoked'; child: Viewer | null}
export interface ParentHomework {
  id: string; childId: string; title: string; subject: string; instructions: string; dueDate: string; dueTime: string | null; dueStatus: string;
  className: string | null; done: boolean; submitted: boolean; submittedAt: string | null; submissionText: string;
  feedback: {id: string; text: string; teacherName: string; createdAt: string}[];
}
export interface QuizSummary {id: string; title: string; subject: string; className: string | null; cardCount: number; version: number; keysIncluded: boolean}

function workState(h: ParentHomework) {
  if (h.feedback.length) return {label: 'Teacher reviewed', note: 'Feedback below is from the teacher.'};
  if (h.submitted) return {label: 'Awaiting teacher review', note: 'Received is not the same as reviewed or graded.'};
  if (h.dueStatus === 'overdue') return {label: 'No submission recorded here', note: 'The app only knows what was submitted in it.'};
  if (h.done) return {label: 'Marked done by your child', note: 'Self-reported, not a submission.'};
  return {label: 'Not started', note: 'Opening practice does not complete the assignment.'};
}

/**
 * Approved parent home (design 13). Data comes only from admin-approved family
 * links; switching child replaces all work, feedback and study context.
 * Pending/revoked links show no child data. No grades, private notes,
 * personal tasks, chats or whereabouts.
 */
export function ParentHome({user, onNavigate}: ScreenProps) {
  const brand = useBrand();
  const [children, setChildren] = useState<ChildLink[] | null>(null);
  const [links, setLinks] = useState<FamilyLink[]>([]);
  const [childId, setChildId] = useState('');
  const [work, setWork] = useState<ParentHomework[] | null>(null);
  const [sets, setSets] = useState<QuizSummary[] | null>(null);
  const [chooser, setChooser] = useState(false);
  const [error, setError] = useState('');
  const opener = useRef<HTMLButtonElement>(null), dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!user.verified) { setChildren([]); return; }
    Promise.all([api<{items: ChildLink[]}>('/family/children'), api<{items: FamilyLink[]}>('/family/links').catch(() => ({items: []}))])
      .then(([c, l]) => { const kids = Array.isArray(c?.items) ? c.items : []; setChildren(kids); setLinks(Array.isArray(l?.items) ? l.items : []); if (kids[0]) setChildId(kids[0].child.id); })
      .catch((e) => { setError(errorText(e, 'Could not load family links.')); setChildren([]); });
  }, [user.id, user.verified]);
  useEffect(() => {
    setWork(null); setSets(null); setChooser(false);
    if (!childId) return;
    let alive = true;
    Promise.all([api<{items: ParentHomework[]}>(`/family/children/${childId}/homework`), api<{items: QuizSummary[]}>(`/family/children/${childId}/quiz-sets`).catch(() => ({items: []}))])
      .then(([h, q]) => { if (alive) { setWork(Array.isArray(h?.items) ? h.items : []); setSets(Array.isArray(q?.items) ? q.items : []); } })
      .catch((e) => alive && setError(errorText(e, 'Could not load this child’s classwork.')));
    return () => { alive = false; };
  }, [childId]);
  useEffect(() => {
    if (!chooser) return;
    dialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') closeChooser(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [chooser]);
  function closeChooser() { setChooser(false); opener.current?.focus(); }

  const child = children?.find((c) => c.child.id === childId)?.child ?? null;
  const feedback = (work ?? []).flatMap((h) => h.feedback.map((f) => ({...f, title: h.title, className: h.className}))).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const awaiting = (work ?? []).find((h) => h.submitted && !h.feedback.length);
  const head = <header className="today-head"><p className="today-crumb">{brand.schoolName ?? brand.productName} / Family space</p><h1>A little help from home.</h1><p className="today-greeting">See what’s coming up. Make time to practice together.</p></header>;

  if (!children) return <div className="today">{head}<p role="status">Loading your family links…</p></div>;
  if (!children.length) {
    const pending = links.some((l) => l.status === 'pending');
    return <div className="today">{head}{error && <p className="community-error" role="alert">{error}</p>}
      <div className="today-empty" role="status"><p><strong>{!user.verified ? 'Your parent account is waiting for approval.' : pending ? 'Your family link is waiting for school approval.' : 'No approved family link yet.'}</strong> Choosing the parent role doesn’t link you to a child. An administrator checks the relationship outside the app before any classwork is shown.</p>
        {user.verified && <button className="secondary" onClick={() => onNavigate('family')}>{pending ? 'See link status' : 'Request a family link'}</button>}</div></div>;
  }
  return <div className="today">
    {head}
    {error && <p className="community-error" role="alert">{error}</p>}
    <div className="parent-viewing"><label htmlFor="parent-child">Viewing</label>
      <select id="parent-child" value={childId} onChange={(e) => setChildId(e.target.value)}>{children.map((c) => <option key={c.child.id} value={c.child.id}>{c.child.displayName}</option>)}</select>
      <span className="today-status">Approved link</span></div>
    <div className="today-grid">
      <div className="today-main">
        <section className="parent-together" aria-labelledby="parent-together-title">
          <p className="today-kicker">STUDY TOGETHER</p>
          <h2 id="parent-together-title">A few questions with {child?.displayName}.</h2>
          <p>Use teacher-shared questions. Read them aloud, give time to think, and talk through the answers.</p>
          <button ref={opener} className="parent-dark-button" onClick={() => setChooser(true)}>Choose practice →</button>
        </section>
        <section aria-labelledby="parent-work-title">
          <h2 id="parent-work-title" className="today-section-title">Class assignments</h2>
          {!work ? <p role="status">Loading…</p> : work.length === 0 ? <p className="community-muted">No class assignments shared for {child?.displayName} right now.</p> : <ul className="parent-work">{work.map((h) => { const s = workState(h); return <li key={h.id}>
            <span className="today-status">{s.label}</span>
            <h3>{h.title}</h3>
            <p>{[h.className ?? h.subject, dueLabel(h.dueStatus, h.dueDate, h.dueTime)].filter(Boolean).join(' · ')}</p>
            <small>{s.note}</small>
          </li>; })}</ul>}
        </section>
      </div>
      <aside className="today-side">
          <SchoolAnnouncements />
        <section className="parent-feedback" aria-labelledby="parent-feedback-title">
          <h2 id="parent-feedback-title">Teacher feedback</h2>
          {feedback ? <><p className="today-kicker">{feedback.title}{feedback.className ? ` · ${feedback.className}` : ''}</p><p>“{feedback.text}”</p><small>{feedback.teacherName} · {new Date(feedback.createdAt).toLocaleDateString()}</small></>
            : awaiting ? <><p className="today-kicker">{awaiting.title}</p><p>No teacher feedback on this submission yet.</p><small>The submission is received and waiting for review.</small></> : <p>No teacher feedback yet.</p>}
        </section>
        <section><h3>Support, with space.</h3><p className="community-muted">You can see permitted classwork and teacher feedback. Private notes, personal tasks and peer messages stay private.</p><button className="secondary" onClick={() => onNavigate('settings')}>Manage reminders</button></section>
      </aside>
    </div>
    {chooser && <div className="community-dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeChooser(); }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="chooser-title" className="community-dialog library-modes">
        <button className="quiet library-close" aria-label="Close" onClick={closeChooser}><X size={18} /></button>
        <h2 id="chooser-title">Practice with {child?.displayName}</h2>
        {!sets ? <p role="status">Loading…</p> : sets.length === 0 ? <p>No teacher-released study sets are shared with {child?.displayName}’s classes yet.</p> : sets.map((s) => <button key={s.id} className="library-mode" onClick={() => onNavigate('family-practice', {childId, setId: s.id})}>
          <span><strong>{s.title}</strong><small>{[s.className, `${s.cardCount} prompt${s.cardCount === 1 ? '' : 's'}`, s.keysIncluded ? 'sample answers included' : 'no answer key'].filter(Boolean).join(' · ')}</small></span>
        </button>)}
      </div>
    </div>}
  </div>;
}
