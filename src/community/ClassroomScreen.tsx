import {useEffect, useState, type FormEvent} from 'react';
import {api} from './api';
import type {ScreenProps, Classroom, ClassPost, Homework, StudySet} from './types';
import {errorText} from './types';
import {dueLabel} from './today-time';

type Tab = 'feed' | 'assigned' | 'study';
function status(h: Homework) {
  if (h.feedback.length) return 'Teacher reviewed';
  if (h.submission?.received || h.submitted) return 'Submission received · awaiting teacher review';
  if (h.done) return 'Marked done by you';
  return 'Not started';
}

/**
 * Approved classroom (design 09): Feed / Assigned / Study for one class, from
 * the real class, post, assignment and study-set routes. A pending member sees
 * no feed, assignments, materials or classmates — the server enforces this
 * too; the UI simply doesn't ask.
 */
export function ClassroomScreen({user, onNavigate, focus}: ScreenProps) {
  const [classes, setClasses] = useState<Classroom[] | null>(null);
  const [classId, setClassId] = useState<string | null>(focus?.classId ?? null);
  const [tab, setTab] = useState<Tab>((focus?.tab as Tab) || 'feed');
  const [posts, setPosts] = useState<ClassPost[]>([]), [work, setWork] = useState<Homework[]>([]), [sets, setSets] = useState<StudySet[]>([]);
  const [draft, setDraft] = useState(''), [title, setTitle] = useState(''), [kind, setKind] = useState<'discussion' | 'announcement'>('discussion');
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    api<{items: Classroom[]}>('/classes').then((r) => { if (!alive) return; setClasses(r.items.filter((c) => !c.archived)); }).catch((e) => alive && (setError(errorText(e, 'Could not load classes.')), setClasses([])));
    return () => { alive = false; };
  }, []);
  const room = classes?.find((c) => c.id === classId) ?? null;
  const isOwner = user.role === 'teacher' && room?.teacher.id === user.id;
  const pending = user.role === 'student' && room?.membershipStatus !== 'approved';
  async function loadRoom(id: string) {
    const [p, h, s] = await Promise.all([
      api<{items: ClassPost[]}>(`/classes/${id}/posts?limit=50`).catch(() => ({items: []})),
      api<{items: Homework[]}>(`/homework?view=all&classId=${encodeURIComponent(id)}`).catch(() => ({items: []})),
      api<{items: StudySet[]}>('/sets').catch(() => ({items: []}))
    ]);
    setPosts(p.items); setWork(h.items.filter((x) => x.classId === id)); setSets(s.items.filter((x) => x.classId === id && x.published));
  }
  useEffect(() => { if (room && !pending) void loadRoom(room.id); }, [room?.id, pending]);

  async function post(e: FormEvent) {
    e.preventDefault();
    if (!room || !draft.trim()) return;
    setBusy(true); setError('');
    try {
      await api(`/classes/${room.id}/posts`, kind === 'announcement' ? {kind, title: title.trim(), body: draft.trim()} : {kind, body: draft.trim()});
      setDraft(''); setTitle(''); await loadRoom(room.id);
    } catch (err) { setError(errorText(err, 'Could not post.')); } finally { setBusy(false); }
  }

  if (!classes) return <section className="room"><p role="status">Loading your classes…</p></section>;
  if (!room) return <section className="room" aria-labelledby="room-pick">
    <p className="today-crumb">Classes</p><h1 id="room-pick">Your classrooms</h1>
    {error && <p className="community-error" role="alert">{error}</p>}
    {classes.length === 0 ? <p>No classes yet.</p> : <ul className="library-list">{classes.map((c) => <li key={c.id}><button className="library-item" onClick={() => setClassId(c.id)}>
      <span className="today-set-icon" aria-hidden="true">{c.subject.slice(0, 2) || 'Cl'}</span><span><strong>{c.title}</strong><small>{[c.period, c.teacher.displayName, c.membershipStatus === 'pending' ? 'Waiting for teacher approval' : ''].filter(Boolean).join(' · ')}</small></span>
    </button></li>)}</ul>}
    <button className="secondary" onClick={() => onNavigate('classes')}>{user.role === 'teacher' ? 'Create or manage classes' : 'Join a class with a code'}</button>
  </section>;

  return <section className="room" aria-labelledby="room-title">
    <button className="quiet" onClick={() => setClassId(null)}>← All classrooms</button>
    <header className="room-head"><p className="today-kicker">{[room.period, room.term].filter(Boolean).join(' · ')}</p><h1 id="room-title">{room.title}</h1><p className="community-muted">{room.teacher.displayName}{room.subject ? ` · ${room.subject}` : ''}</p></header>
    {pending ? <div className="today-empty" role="status"><p><strong>Waiting for your teacher to approve you.</strong> The class feed, assignments, materials and classmates appear after approval.</p></div> : <>
      <div className="room-tabs" role="tablist" aria-label="Classroom sections">
        {(['feed', 'assigned', 'study'] as Tab[]).map((t) => <button key={t} role="tab" aria-selected={tab === t} className="library-chip" onClick={() => setTab(t)}>{t === 'feed' ? 'Feed' : t === 'assigned' ? 'Assigned' : 'Study'}</button>)}
      </div>
      {error && <p className="community-error" role="alert">{error}</p>}
      {tab === 'feed' && <div role="tabpanel" aria-label="Feed" className="room-panel">
        {(user.role === 'student' || isOwner) && <form className="community-card room-compose" onSubmit={post}>
          {isOwner && <><label htmlFor="room-kind">Post type</label><select id="room-kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}><option value="discussion">Class question / discussion</option><option value="announcement">Announcement</option></select>
            {kind === 'announcement' && <><label htmlFor="room-title-input">Title</label><input id="room-title-input" value={title} maxLength={120} required onChange={(e) => setTitle(e.target.value)} /></>}</>}
          <label htmlFor="room-draft">{user.role === 'student' ? 'Ask or answer a class question' : 'Message'}</label>
          <textarea id="room-draft" rows={2} maxLength={4000} value={draft} onChange={(e) => setDraft(e.target.value)} />
          <button className="primary" disabled={busy || !draft.trim()}>{busy ? 'Posting…' : 'Post to class'}</button>
          <small className="community-muted">Visible only to this class and its teacher.</small>
        </form>}
        {posts.length === 0 ? <p className="community-muted">No posts yet.</p> : <ul className="room-posts">{posts.map((p) => <li key={p.id} className={`room-post ${p.kind}`}>
          <p className="today-post-meta"><strong>{p.author.displayName}</strong> · {p.kind === 'announcement' ? 'Announcement' : 'Discussion'} · {new Date(p.createdAt).toLocaleDateString()}</p>
          {p.title && <h3>{p.title}</h3>}<p>{p.body}</p>
        </li>)}</ul>}
      </div>}
      {tab === 'assigned' && <div role="tabpanel" aria-label="Assigned" className="room-panel">
        {work.length === 0 ? <p className="community-muted">No assignments for this class.</p> : work.map((h) => <article key={h.id} className="today-assigned">
          <div className="today-assigned-top"><span className="today-tag">ASSIGNMENT</span>{user.role === 'student' && <span className="today-status">{status(h)}</span>}</div>
          <h3>{h.title}</h3><p>{h.instructions}</p><p><strong>{dueLabel(h.dueStatus, h.dueDate, h.dueTime)}</strong></p>
          <button className="secondary" onClick={() => onNavigate(isOwner ? 'review' : 'homework', isOwner ? {homeworkId: h.id} : undefined)}>{isOwner ? 'Review submissions' : 'Open in Assignments'}</button>
        </article>)}
        <p className="today-footnote">Assignments are separate from optional practice. Nothing completes automatically, and nothing here is an official grade.</p>
      </div>}
      {tab === 'study' && <div role="tabpanel" aria-label="Study" className="room-panel">
        {sets.length === 0 ? <p className="community-muted">No published class material yet.</p> : sets.map((s) => <article key={s.id} className="today-set">
          <span className="today-set-icon" aria-hidden="true">Aa</span><div><h3>{s.title}</h3><p>{s.subject} · teacher-shared · {s.cards.length} cards</p></div>
          {user.role === 'student' && <button className="primary" onClick={() => onNavigate('library', {setId: s.id})}>Study</button>}
        </article>)}
      </div>}
    </>}
  </section>;
}
