import {useEffect, useRef, useState} from 'react';
import {Plus, Share2, Megaphone} from 'lucide-react';
import {api} from './api';
import {SchoolAnnouncements} from './SchoolAnnouncements';
import {useBrand} from '../brand/brand';
import type {ScreenProps, Classroom, Homework, Submission, ClassPost} from './types';
import {errorText} from './types';
import {dueLabel} from './today-time';

interface Pending {homework: Homework; waiting: Submission[]}

/**
 * Approved teacher home (design 10). Counts come from real submission records
 * for the teacher's own assignments: received-awaiting-feedback is kept
 * separate from reviewed work. No private notes, peer messages, attendance or
 * performance metrics.
 */
export function TeacherHome({user, onNavigate}: ScreenProps) {
  const brand = useBrand();
  const [classes, setClasses] = useState<Classroom[] | null>(null);
  const [work, setWork] = useState<Homework[]>([]);
  const [pending, setPending] = useState<Pending[]>([]);
  const [question, setQuestion] = useState<(ClassPost & {className: string}) | null>(null);
  const [filter, setFilter] = useState('all');
  const [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  useEffect(() => {
    if (!user.verified) return;
    (async () => {
      try {
        const [c, h] = await Promise.all([api<{items: Classroom[]}>('/classes'), api<{items: Homework[]}>('/homework?view=all')]);
        const own = (Array.isArray(c?.items) ? c.items : []).filter((x) => !x.archived && x.teacher.id === user.id);
        const assignments = (Array.isArray(h?.items) ? h.items : []).filter((x) => x.kind === 'class' && own.some((o) => o.id === x.classId));
        const subs = await Promise.all(assignments.slice(0, 25).map(async (a) => {
          try { return {homework: a, waiting: (await api<{items: Submission[]}>(`/homework/${a.id}/submissions`)).items.filter((s) => s.submitted && !s.feedback.length)}; } catch { return {homework: a, waiting: []}; }
        }));
        let q: typeof question = null;
        for (const room of own.slice(0, 4)) {
          try { const posts = await api<{items: ClassPost[]}>(`/classes/${room.id}/posts?limit=10`); const d = posts.items.find((p) => p.kind === 'discussion' && p.author.role === 'student'); if (d) { q = {...d, className: room.title}; break; } } catch { /* skip */ }
        }
        if (!alive.current) return;
        setClasses(own); setWork(assignments); setPending(subs.filter((s) => s.waiting.length)); setQuestion(q);
      } catch (e) { if (alive.current) { setError(errorText(e, 'Could not load your teaching day.')); setClasses([]); } }
    })();
  }, [user.id, user.verified]);

  const head = <header className="today-head"><p className="today-crumb">{brand.schoolName ?? brand.productName} / Teaching space</p><h1>Your teaching day.</h1><p className="today-greeting">{user.displayName} · your classes and what’s next.</p></header>;
  if (!user.verified) return <div className="today">{head}<div className="today-empty" role="status"><p><strong>Your teacher account is waiting for approval.</strong> A school administrator verifies staff outside the app. Class data and class actions appear after approval.</p></div></div>;

  const shown = (classes ?? []).filter((c) => filter === 'all' || c.id === filter);
  const shownPending = pending.filter((p) => filter === 'all' || p.homework.classId === filter);
  const upcoming = work.filter((w) => (filter === 'all' || w.classId === filter) && w.dueStatus !== 'overdue').sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];
  return <div className="today">
    {head}
    <div className="community-actions teacher-actions">
      <button className="primary" onClick={() => onNavigate('create')}><Plus size={16} aria-hidden="true" />Create &amp; assign practice</button>
      <button className="secondary" onClick={() => onNavigate('sets')}><Share2 size={16} aria-hidden="true" />Share material</button>
      <button className="secondary" onClick={() => onNavigate('classroom')}><Megaphone size={16} aria-hidden="true" />Post an update</button>
    </div>
    {error && <p className="community-error" role="alert">{error}</p>}
    {!classes ? <p role="status">Loading your classes…</p> : <div className="today-grid">
      <div className="today-main">
        <section aria-labelledby="th-classes">
          <div className="today-section-row"><h2 id="th-classes" className="today-section-title">Your classes</h2>
            {classes.length > 1 && <label className="th-filter">Show <select aria-label="Show class" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="all">All classes</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.title}{c.period ? ` · ${c.period}` : ''}</option>)}</select></label>}</div>
          {classes.length === 0 ? <div className="today-empty"><p>No classes yet. Create a section and share its code with your students.</p><button className="primary" onClick={() => onNavigate('classes')}>Create a class</button></div> :
            <div className="th-classes">{shown.map((c) => <article key={c.id} className="today-set th-class">
              <div><span className="today-chip th-chip">{c.period || 'Section'}</span><h3>{c.title}</h3><p>{c.approvedCount ?? 0} approved · {c.pendingCount ?? 0} waiting to join</p></div>
              <button className="secondary" onClick={() => onNavigate('classroom', {classId: c.id})}>Open classroom →</button>
            </article>)}</div>}
        </section>
        <section aria-labelledby="th-feedback">
          <h2 id="th-feedback" className="today-section-title">Ready for your feedback</h2>
          {shownPending.length === 0 ? <p className="community-muted">No received submissions are waiting for feedback.</p> : shownPending.slice(0, 3).map((p) => <article key={p.homework.id} className="th-feedback">
            <p className="today-kicker">SUBMISSIONS RECEIVED</p>
            <h3>{p.homework.title}</h3>
            <p>{p.homework.className}</p>
            <p><strong>{p.waiting.length} submission{p.waiting.length === 1 ? '' : 's'} to review</strong></p>
            <button className="primary" onClick={() => onNavigate('review', {homeworkId: p.homework.id})}>Review submissions →</button>
            <small>Received work is not automatically marked reviewed.</small>
          </article>)}
        </section>
        <section aria-labelledby="th-question">
          <h2 id="th-question" className="today-section-title">A question from your class</h2>
          {question ? <article className="today-post"><p className="today-post-meta"><strong>{question.author.displayName}</strong> · {question.className}</p><p className="today-bubble">{question.body}</p>
            <button className="quiet" onClick={() => onNavigate('classroom', {classId: question.classId})}>Reply in the classroom →</button></article> : <p className="community-muted">No student questions in your classes right now.</p>}
        </section>
      </div>
      <aside className="today-side">
          <SchoolAnnouncements />
        <section aria-labelledby="th-assigned">
          {upcoming ? <article className="today-invite"><p className="today-kicker">ASSIGNED PRACTICE</p><h3 id="th-assigned">{upcoming.title}</h3><p>{upcoming.className} · {dueLabel(upcoming.dueStatus, upcoming.dueDate, upcoming.dueTime)}</p>
            <button className="secondary" onClick={() => onNavigate('review', {homeworkId: upcoming.id})}>View assignment →</button></article>
            : <div className="today-invite today-invite--empty"><h3 id="th-assigned">Nothing assigned yet</h3><p>Start from your lesson notes.</p><button className="secondary" onClick={() => onNavigate('create')}>Create practice</button></div>}
        </section>
        <section><h2 className="today-section-title">Keep your class connected.</h2><p className="community-muted">Share a study set, post a question or respond where your students are discussing the material.</p><p className="community-muted">Private student notes and peer conversations don’t appear in this dashboard.</p></section>
      </aside>
    </div>}
  </div>;
}
