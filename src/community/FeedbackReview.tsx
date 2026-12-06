import {useEffect, useState} from 'react';
import {ChevronLeft} from 'lucide-react';
import {api} from './api';
import type {ScreenProps, Homework, Submission} from './types';
import {errorText} from './types';

type Filter = 'received' | 'reviewed';

/**
 * Approved teacher work review and feedback (design 12). Shows only the
 * teacher's own class assignment submissions; drafts are per student and kept
 * in memory; sending writes real feedback through the homework API. No
 * automatic grade or AI assessment.
 */
export function FeedbackReview({user, onNavigate, focus}: ScreenProps) {
  const [assignments, setAssignments] = useState<Homework[] | null>(null);
  const [homeworkId, setHomeworkId] = useState(focus?.homeworkId ?? '');
  const [subs, setSubs] = useState<Submission[] | null>(null);
  const [filter, setFilter] = useState<Filter>('received');
  const [studentId, setStudentId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [showPreview, setShowPreview] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  useEffect(() => {
    api<{items: Homework[]}>('/homework?view=all').then((r) => {
      const own = r.items.filter((h) => h.kind === 'class' && h.canReview);
      setAssignments(own);
      if (!homeworkId && own[0]) setHomeworkId(own[0].id);
    }).catch((e) => { setError(errorText(e, 'Could not load assignments.')); setAssignments([]); });
  }, []);
  async function loadSubs(id: string) {
    try { setSubs((await api<{items: Submission[]}>(`/homework/${id}/submissions`)).items); } catch (e) { setError(errorText(e, 'You can’t review this assignment.')); setSubs([]); }
  }
  useEffect(() => { if (homeworkId) { setSubs(null); setStudentId(null); void loadSubs(homeworkId); } }, [homeworkId]);

  if (user.role !== 'teacher' || !user.verified) return <section className="review"><h1>Review work</h1><p>Only approved teachers can review their own class submissions.</p></section>;
  const hw = assignments?.find((a) => a.id === homeworkId) ?? null;
  const received = (subs ?? []).filter((s) => s.submitted && !s.feedback.length);
  const reviewed = (subs ?? []).filter((s) => s.feedback.length > 0);
  const list = filter === 'received' ? received : reviewed;
  const current = (subs ?? []).find((s) => s.student?.id === studentId) ?? null;
  const draft = studentId ? drafts[studentId] ?? '' : '';

  async function send() {
    if (!current?.student || !draft.trim() || !hw) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await api(`/homework/${hw.id}/feedback`, {studentId: current.student.id, text: draft.trim()});
      setDrafts((d) => ({...d, [current.student!.id]: ''}));
      setNotice(`Feedback sent to ${current.student.displayName}. It appears on their assignment.`);
      await loadSubs(hw.id);
    } catch (e) { setError(errorText(e, 'Feedback was not sent.')); } finally { setBusy(false); }
  }

  return <section className={`review ${current ? 'has-focus' : ''}`} aria-labelledby="review-title">
    <button className="quiet" onClick={() => onNavigate('home')}><ChevronLeft size={16} aria-hidden="true" />Teaching home</button>
    <h1 id="review-title">Review work</h1>
    {error && <p className="community-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!assignments ? <p role="status">Loading…</p> : assignments.length === 0 ? <p className="community-muted">No class assignments to review yet.</p> : <>
      <label htmlFor="review-assignment">Assignment</label>
      <select id="review-assignment" value={homeworkId} onChange={(e) => setHomeworkId(e.target.value)}>{assignments.map((a) => <option key={a.id} value={a.id}>{a.title}{a.className ? ` · ${a.className}` : ''}</option>)}</select>
      <div className="review-grid">
        <div className="review-queue">
          <div className="room-tabs" role="tablist" aria-label="Submission filter">
            <button role="tab" className="library-chip" aria-selected={filter === 'received'} onClick={() => setFilter('received')}>Received ({received.length})</button>
            <button role="tab" className="library-chip" aria-selected={filter === 'reviewed'} onClick={() => setFilter('reviewed')}>Reviewed ({reviewed.length})</button>
          </div>
          {!subs ? <p role="status">Loading submissions…</p> : list.length === 0 ? <p className="community-muted">{filter === 'received' ? 'Nothing waiting for feedback.' : 'No reviewed submissions yet.'}</p> :
            <ul className="library-list">{list.map((s) => <li key={s.student?.id}><button className="library-item" aria-current={studentId === s.student?.id ? 'true' : undefined} onClick={() => { setStudentId(s.student?.id ?? null); setShowPreview(false); }}>
              <span className="today-vs"><span>{s.student?.displayName.slice(0, 1)}</span></span><span><strong>{s.student?.displayName}</strong><small>{s.feedback.length ? 'Reviewed' : `Received ${s.submittedAt ? new Date(s.submittedAt).toLocaleDateString() : ''}`}{drafts[s.student?.id ?? ''] ? ' · draft saved' : ''}</small></span>
            </button></li>)}</ul>}
          {subs && <p className="today-footnote">Only students with a received submission or feedback are listed. Marking work done is not a submission.</p>}
        </div>
        <div className="review-detail">
          {!current ? <p className="community-muted">Choose a student to read their submission.</p> : <>
            <button className="quiet review-back" onClick={() => setStudentId(null)}><ChevronLeft size={16} aria-hidden="true" />Back to list</button>
            <h2>{current.student?.displayName}</h2>
            <p className="today-kicker">SUBMITTED RESPONSE{current.revision > 1 ? ` · revision ${current.revision}` : ''}</p>
            <blockquote className="review-response">{current.text || 'No text was submitted.'}</blockquote>
            {current.feedback.length > 0 && <><p className="today-kicker">FEEDBACK ALREADY SENT</p><ul className="quiz-missed">{current.feedback.map((f) => <li key={f.id}><span>{f.text}</span><small>{f.teacherName} · {new Date(f.createdAt).toLocaleDateString()}</small></li>)}</ul></>}
            <label htmlFor="review-draft">Feedback for {current.student?.displayName}</label>
            <textarea id="review-draft" rows={4} maxLength={2000} value={draft} onChange={(e) => setDrafts((d) => ({...d, [studentId!]: e.target.value}))} />
            <button className="quiet" aria-expanded={showPreview} onClick={() => setShowPreview(!showPreview)}>{showPreview ? 'Hide' : 'Show'} what the student sees</button>
            {showPreview && <div className="review-preview"><p className="today-kicker">STUDENT VIEW</p><p><strong>{hw?.title}</strong></p><p>Teacher feedback: {draft.trim() || '(empty)'}</p></div>}
            <div className="community-actions"><button className="primary" disabled={busy || !draft.trim()} onClick={() => void send()}>{busy ? 'Sending…' : 'Send feedback'}</button></div>
            <p className="community-muted">Feedback is a comment, not a grade. Drafts stay on this page only.</p>
          </>}
        </div>
      </div>
    </>}
  </section>;
}
