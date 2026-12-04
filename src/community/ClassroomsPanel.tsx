import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from './api';
import type { Viewer } from './api';

interface MeetingWindow { days: number[]; start: string; end: string }
interface DateException { date: string; closed: boolean; start?: string; end?: string; note?: string }
interface TeacherRef { id: string; displayName: string }
interface Classroom {
  id: string;
  campus: string;
  title: string;
  subject: string;
  period: string;
  term: string;
  teacher: TeacherRef;
  schedule: MeetingWindow[];
  timeZone: string;
  exceptions: DateException[];
  archived: boolean;
  createdAt: string;
  code?: string;
  codeEnabled?: boolean;
  membershipStatus?: 'pending' | 'approved' | 'removed';
  pendingCount?: number;
  approvedCount?: number;
}
interface RosterEntry {
  userId: string;
  displayName: string;
  verified: boolean;
  status: 'pending' | 'approved' | 'removed';
  joinedAt: string;
  decidedAt: string | null;
}
interface RosterGroups {
  pending: RosterEntry[];
  approved: RosterEntry[];
  removed: RosterEntry[];
  counts: { pending: number; approved: number; removed: number };
}
interface ClassPost {
  id: string;
  classId: string;
  kind: 'announcement' | 'discussion';
  title: string;
  body: string;
  author: { id: string; displayName: string; role: string };
  isOwn: boolean;
  canDelete: boolean;
  reportedByMe: boolean;
  createdAt: string;
}
interface PostReport {
  id: string;
  postId: string;
  reason: string;
  details: string;
  status: 'open' | 'reviewed' | 'dismissed';
  createdAt: string;
  resolvedAt: string | null;
  post: { id: string; kind: string; title: string; body: string; deleted: boolean; createdAt: string; author: { id: string; displayName: string } } | null;
}
interface JoinPreview {
  id: string;
  campus: string;
  title: string;
  subject: string;
  period: string;
  term: string;
  teacher: TeacherRef;
  membershipStatus: 'pending' | 'approved' | null;
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const REPORT_REASONS: Array<{ value: string; label: string }> = [
  { value: 'harassment', label: 'Harassment or targeting' },
  { value: 'spam', label: 'Spam or repeated posting' },
  { value: 'unsafe', label: 'Unsafe or harmful content' },
  { value: 'off_topic', label: 'Off-topic for class' },
  { value: 'other', label: 'Something else' }
];

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'That action could not be completed. Please try again.';
}

function scheduleText(schedule: MeetingWindow[]): string {
  if (!schedule.length) return 'Meeting times not set';
  return schedule.map((entry) => {
    const days = entry.days.map((day) => DAY_NAMES[day] ?? '?').join('/');
    return `${days} ${entry.start}–${entry.end}`;
  }).join(' · ');
}

function when(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function ReportForm({ post, onClose, onSent }: { post: ClassPost; onClose: () => void; onSent: (text: string) => void }) {
  const [reason, setReason] = useState('harassment');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(`/classes/${post.classId}/posts/${post.id}/report`, { reason, details }, 'POST');
      onSent('Report sent privately to the class teacher. They decide whether the post stays up.');
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="community-card" onSubmit={submit}>
      <h4>Report this post</h4>
      <p className="community-muted">The teacher sees the post and why you reported it, not your name as the reporter.</p>
      {error && <p className="community-error" role="alert">{error}</p>}
      <label htmlFor={`report-reason-${post.id}`}>Report reason</label>
      <select id={`report-reason-${post.id}`} value={reason} onChange={(event) => setReason(event.target.value)}>
        {REPORT_REASONS.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
      </select>
      <label htmlFor={`report-details-${post.id}`}>What happened? (optional)</label>
      <textarea id={`report-details-${post.id}`} maxLength={300} value={details} onChange={(event) => setDetails(event.target.value)} />
      <div className="community-actions">
        <button className="primary" disabled={busy}>{busy ? 'Sending…' : 'Send report'}</button>
        <button type="button" className="quiet" onClick={onClose}>Cancel</button>
      </div>
    </form>
  );
}

export function ClassroomsPanel({ user }: { user: Viewer }) {
  const [classes, setClasses] = useState<Classroom[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [listVersion, setListVersion] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Classroom | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [detailVersion, setDetailVersion] = useState(0);
  const [roster, setRoster] = useState<RosterGroups | null>(null);
  const [posts, setPosts] = useState<ClassPost[]>([]);
  const [reports, setReports] = useState<PostReport[]>([]);
  const [reportsError, setReportsError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [action, setAction] = useState<string | null>(null);

  // teacher create form
  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState('');
  const [period, setPeriod] = useState('');
  const [term, setTerm] = useState('');
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('10:00');
  const [noTimes, setNoTimes] = useState(false);
  const [timeZone, setTimeZone] = useState('America/New_York');

  // student join form
  const [code, setCode] = useState('');
  const [preview, setPreview] = useState<JoinPreview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState('');

  // conversations
  const [announcementTitle, setAnnouncementTitle] = useState('');
  const [announcementBody, setAnnouncementBody] = useState('');
  const [discussionBody, setDiscussionBody] = useState('');
  const [reportingPost, setReportingPost] = useState<string | null>(null);

  const isTeacher = user.role === 'teacher';
  const isStudent = user.role === 'student';
  const isAdmin = user.role === 'admin';

  useEffect(() => {
    if (user.role === 'parent') {
      setListLoading(false);
      return undefined;
    }
    let cancelled = false;
    setListLoading(true);
    setLoadError('');
    api<{ items: Classroom[] }>('/classes')
      .then((result) => { if (!cancelled) setClasses(result.items); })
      .catch((failure) => { if (!cancelled) setLoadError(messageOf(failure)); })
      .finally(() => { if (!cancelled) setListLoading(false); });
    return () => { cancelled = true; };
  }, [user.role, listVersion]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setRoster(null);
      setPosts([]);
      setReports([]);
      return undefined;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDetailError('');
    setReportsError('');
    (async () => {
      try {
        const [detailResult, rosterResult, postsResult] = await Promise.all([
          api<{ item: Classroom }>(`/classes/${selectedId}`),
          api<{ items: RosterGroups }>(`/classes/${selectedId}/roster`),
          api<{ items: ClassPost[] }>(`/classes/${selectedId}/posts`)
        ]);
        let reportItems: PostReport[] = [];
        let reportFailure = '';
        if (user.role === 'teacher' && detailResult.item.teacher.id === user.id) {
          try {
            const result = await api<{ items: PostReport[] }>(`/classes/${selectedId}/reports`);
            reportItems = result.items;
          } catch (failure) {
            reportFailure = messageOf(failure);
          }
        }
        if (!cancelled) {
          setDetail(detailResult.item);
          setRoster(rosterResult.items);
          setPosts(postsResult.items);
          setReports(reportItems);
          setReportsError(reportFailure);
        }
      } catch (failure) {
        if (!cancelled) setDetailError(messageOf(failure));
      } finally {
        if (!cancelled) setDetailLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [selectedId, detailVersion, user.role, user.id]);

  function refreshList() { setListVersion((value) => value + 1); }
  function refreshDetail() { setDetailVersion((value) => value + 1); }
  function openClass(classId: string) {
    if (classId !== selectedId) {
      setDetail(null);
      setRoster(null);
      setPosts([]);
      setReports([]);
    }
    setSelectedId(classId);
    setNotice('');
    setError('');
    setReportingPost(null);
  }
  function resetFeedback() {
    setNotice('');
    setError('');
  }

  async function createSection(event: FormEvent) {
    event.preventDefault();
    resetFeedback();
    if (!noTimes && days.length === 0) {
      setError('Choose at least one meeting day, or mark the meeting times as not set yet.');
      return;
    }
    setAction('create');
    try {
      const result = await api<{ item: Classroom }>('/classes', {
        title, subject, period, term, timeZone,
        schedule: noTimes ? [] : [{ days, start, end }]
      }, 'POST');
      setNotice(`Section created. Join code ${result.item.code} — share it only with students in this section.`);
      setTitle('');
      setSubject('');
      setPeriod('');
      setTerm('');
      setDetail(null);
      setRoster(null);
      setPosts([]);
      setReports([]);
      setSelectedId(result.item.id);
      refreshList();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setAction(null);
    }
  }

  async function rotateCode() {
    if (!detail) return;
    resetFeedback();
    setAction('rotate');
    try {
      const result = await api<{ item: { code: string } }>(`/classes/${detail.id}/code/rotate`, {}, 'POST');
      setNotice(`New join code: ${result.item.code}. The previous code no longer works.`);
      refreshDetail();
      refreshList();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setAction(null);
    }
  }

  async function toggleEnrollment() {
    if (!detail || typeof detail.codeEnabled !== 'boolean') return;
    resetFeedback();
    setAction('toggle-code');
    try {
      await api(`/classes/${detail.id}`, { codeEnabled: !detail.codeEnabled }, 'PATCH');
      setNotice(detail.codeEnabled ? 'Enrollment closed. Existing members keep access.' : 'Enrollment reopened with the current code.');
      refreshDetail();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setAction(null);
    }
  }

  async function decideMembership(entry: RosterEntry, status: 'approved' | 'removed') {
    if (!detail) return;
    resetFeedback();
    setAction(`member:${entry.userId}`);
    try {
      await api(`/classes/${detail.id}/memberships/${entry.userId}`, { status }, 'PATCH');
      setNotice(status === 'approved'
        ? `${entry.displayName} is enrolled and verified for community features. Class access still depends on this membership.`
        : `${entry.displayName} was removed from this class. Their account stays verified.`);
      refreshDetail();
      refreshList();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setAction(null);
    }
  }

  async function postAnnouncement(event: FormEvent) {
    event.preventDefault();
    if (!detail) return;
    resetFeedback();
    setAction('announcement');
    try {
      await api(`/classes/${detail.id}/posts`, { kind: 'announcement', title: announcementTitle, body: announcementBody }, 'POST');
      setAnnouncementTitle('');
      setAnnouncementBody('');
      setNotice('Announcement posted to the class.');
      refreshDetail();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setAction(null);
    }
  }

  async function postDiscussion(event: FormEvent) {
    event.preventDefault();
    if (!detail) return;
    resetFeedback();
    setAction('discussion');
    try {
      await api(`/classes/${detail.id}/posts`, { kind: 'discussion', body: discussionBody }, 'POST');
      setDiscussionBody('');
      setNotice('Discussion posted.');
      refreshDetail();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setAction(null);
    }
  }

  async function deletePost(post: ClassPost) {
    resetFeedback();
    setAction(`delete:${post.id}`);
    try {
      await api(`/classes/${post.classId}/posts/${post.id}`, undefined, 'DELETE');
      setNotice('Post deleted.');
      refreshDetail();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setAction(null);
    }
  }

  async function resolveReport(report: PostReport, removePost: boolean) {
    if (!detail) return;
    resetFeedback();
    setAction(`report:${report.id}`);
    try {
      await api(`/classes/${detail.id}/reports/${report.id}`, {
        status: 'reviewed',
        ...(removePost ? { removePost: true } : {})
      }, 'PATCH');
      setNotice(removePost ? 'Report reviewed and the post was removed.' : 'Report marked reviewed.');
      refreshDetail();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setAction(null);
    }
  }

  async function lookUpCode(event: FormEvent) {
    event.preventDefault();
    setPreview(null);
    setPreviewError('');
    setPreviewBusy(true);
    try {
      const result = await api<{ item: JoinPreview }>('/classes/preview', { code }, 'POST');
      setPreview(result.item);
    } catch (failure) {
      setPreviewError(messageOf(failure));
    } finally {
      setPreviewBusy(false);
    }
  }

  async function requestJoin() {
    setPreviewError('');
    setPreviewBusy(true);
    try {
      await api('/classes/join', { code }, 'POST');
      setNotice('Join request sent. A teacher must approve it before class content or the schedule appears.');
      setPreview(null);
      setCode('');
      refreshList();
    } catch (failure) {
      setPreviewError(messageOf(failure));
    } finally {
      setPreviewBusy(false);
    }
  }

  function sentReport(text: string) {
    setReportingPost(null);
    setNotice(text);
    refreshDetail();
  }

  if (user.role === 'parent') {
    return (
      <section className="community-panel">
        <p className="community-eyebrow">CLASSROOMS</p>
        <h2>Classrooms</h2>
        <p className="community-muted">
          Parent accounts do not have general classroom access. If a guardian link is approved for your child,
          their permitted homework and family view will appear separately.
        </p>
      </section>
    );
  }

  return (
    <section className="community-panel">
      <p className="community-eyebrow">RIVER DELL CLASSROOMS</p>
      <h2>{isTeacher ? 'Your sections' : isAdmin ? 'Classroom oversight' : 'Your classes'}</h2>
      <p className="community-muted">
        {isTeacher
          ? 'Create a section, share its code only with that class, approve enrollment and talk with students here.'
          : isAdmin
            ? 'Role-limited read access for support. Join codes and enrollment decisions stay with the owning teacher.'
            : 'Join your own sections with a teacher-provided code. Being in a class never shows classmates’ private schedules or messages.'}
      </p>
      <p className="community-muted">
        Class membership comes from approved sections. A class code is not identity verification, and schedules are
        teacher-entered times — not attendance or location.
      </p>

      {notice && <p className="community-badge" role="status">{notice}</p>}
      {error && <p className="community-error" role="alert">{error}</p>}

      {isTeacher && (
        <form className="community-card" onSubmit={createSection}>
          <h3>Create a section</h3>
          <p className="community-muted">A section belongs to your account and campus. A random join code is generated.</p>
          <div className="community-grid">
            <div>
              <label htmlFor="class-title">Class title</label>
              <input id="class-title" required maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} />
            </div>
            <div>
              <label htmlFor="class-subject">Subject</label>
              <input id="class-subject" required maxLength={80} value={subject} onChange={(event) => setSubject(event.target.value)} />
            </div>
            <div>
              <label htmlFor="class-period">Period or block</label>
              <input id="class-period" required maxLength={40} value={period} onChange={(event) => setPeriod(event.target.value)} />
            </div>
            <div>
              <label htmlFor="class-term">Term</label>
              <input id="class-term" required maxLength={40} value={term} onChange={(event) => setTerm(event.target.value)} />
            </div>
          </div>
          <fieldset>
            <legend>Meeting days</legend>
            <div className="community-row">
              {DAY_NAMES.map((label, day) => (
                <label key={label} className="community-check">
                  <input
                    type="checkbox"
                    checked={days.includes(day)}
                    disabled={noTimes}
                    onChange={(event) => setDays((current) => event.target.checked
                      ? [...current, day].sort((a, b) => a - b)
                      : current.filter((value) => value !== day))}
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="community-check">
            <input type="checkbox" checked={noTimes} onChange={(event) => setNoTimes(event.target.checked)} />
            Meeting times are not set yet
          </label>
          <div className="community-grid">
            <div>
              <label htmlFor="class-start">Start time</label>
              <input id="class-start" type="time" value={start} disabled={noTimes} onChange={(event) => setStart(event.target.value)} />
            </div>
            <div>
              <label htmlFor="class-end">End time</label>
              <input id="class-end" type="time" value={end} disabled={noTimes} onChange={(event) => setEnd(event.target.value)} />
            </div>
            <div>
              <label htmlFor="class-timezone">Time zone</label>
              <input id="class-timezone" required value={timeZone} onChange={(event) => setTimeZone(event.target.value)} />
            </div>
          </div>
          <p className="community-muted">
            No official bell schedule is assumed. Now/Next uses only these teacher-entered times; you can leave them
            unset and add them later.
          </p>
          <button className="primary" disabled={action === 'create'}>
            {action === 'create' ? 'Creating…' : 'Create section'}
          </button>
        </form>
      )}

      {isStudent && (
        <div className="community-card">
          <h3>Join a class</h3>
          <p className="community-muted">Enter the code from your teacher. A request becomes visible to the teacher, but no class content opens until it is approved.</p>
          <form onSubmit={lookUpCode}>
            <label htmlFor="class-code">Class code</label>
            <input id="class-code" required autoComplete="off" maxLength={16} value={code} onChange={(event) => {
              setCode(event.target.value);
              setPreview(null);
              setPreviewError('');
            }} />
            <div className="community-actions">
              <button className="secondary" disabled={previewBusy || !code.trim()}>{previewBusy ? 'Looking up…' : 'Look up code'}</button>
            </div>
          </form>
          {previewError && <p className="community-error" role="alert">{previewError}</p>}
          {preview && (
            <div className="community-card">
              <h4>{preview.title}</h4>
              <p>{preview.subject} · {preview.period} · {preview.term}</p>
              <p className="community-muted">Teacher: {preview.teacher.displayName} · {preview.campus === 'rdhs' ? 'High school' : 'Middle school'}</p>
              {preview.membershipStatus === 'approved' ? (
                <button className="primary" onClick={() => openClass(preview.id)}>Open class</button>
              ) : preview.membershipStatus === 'pending' ? (
                <p className="community-badge">Approval pending</p>
              ) : (
                <button className="primary" onClick={requestJoin} disabled={previewBusy}>
                  {previewBusy ? 'Sending…' : 'Request to join'}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <h3>{isTeacher ? 'Sections you own' : isAdmin ? 'All sections' : 'Your memberships'}</h3>
      {listLoading && <p className="community-muted" role="status">Loading classes…</p>}
      {loadError && <p className="community-error" role="alert">{loadError}</p>}
      {!listLoading && !loadError && classes.length === 0 && (
        <p className="community-muted">
          {isTeacher ? 'You have not created a section yet.' : isAdmin ? 'No sections exist yet.' : 'No classes yet. Join one with a teacher-provided code.'}
        </p>
      )}
      <div className="community-grid">
        {classes.map((classroom) => (
          <article key={classroom.id} className="community-card">
            <div className="community-row">
              <div>
                <h4>{classroom.title}</h4>
                <p className="community-muted">{classroom.subject} · {classroom.period} · {classroom.term}</p>
              </div>
              {classroom.archived && <span className="community-badge">Archived</span>}
              {classroom.membershipStatus === 'pending' && <span className="community-badge">Approval pending</span>}
              {classroom.membershipStatus === 'approved' && <span className="community-badge">Approved member</span>}
              {isTeacher && (classroom.pendingCount ?? 0) > 0 && <span className="community-badge">{classroom.pendingCount} pending</span>}
            </div>
            <p>{scheduleText(classroom.schedule)} · {classroom.timeZone}</p>
            <p className="community-muted">Teacher: {classroom.teacher.displayName}</p>
            {isTeacher && classroom.code && (
              <p className="community-muted">Join code: <strong>{classroom.code}</strong>{classroom.codeEnabled === false ? ' (enrollment closed)' : ''}</p>
            )}
            <div className="community-actions">
              {(!isStudent || classroom.membershipStatus === 'approved') && (
                <button className="secondary" onClick={() => openClass(classroom.id)}>
                  {selectedId === classroom.id ? 'Section open' : isTeacher ? 'Manage section' : 'Open class'}
                </button>
              )}
              {isStudent && classroom.membershipStatus === 'pending' && <span className="community-muted">Waiting for teacher approval</span>}
            </div>
          </article>
        ))}
      </div>

      {selectedId && detailLoading && <p className="community-muted" role="status">Loading section…</p>}
      {detailError && <p className="community-error" role="alert">{detailError}</p>}

      {detail && (
        <section className="community-panel">
          <div className="community-row">
            <div>
              <p className="community-eyebrow">{detail.archived ? 'ARCHIVED SECTION' : 'SECTION'}</p>
              <h3>{detail.title}</h3>
              <p className="community-muted">{detail.subject} · {detail.period} · {detail.term} · {detail.campus === 'rdhs' ? 'High school' : 'Middle school'}</p>
            </div>
          </div>
          <p>{scheduleText(detail.schedule)} · {detail.timeZone}</p>
          {detail.exceptions.length > 0 && (
            <p className="community-muted">
              Date exceptions: {detail.exceptions.map((entry) => entry.closed
                ? `${entry.date} closed${entry.note ? ` (${entry.note})` : ''}`
                : `${entry.date} ${entry.start}–${entry.end}${entry.note ? ` (${entry.note})` : ''}`).join(' · ')}
            </p>
          )}

          {isTeacher && detail.code && (
            <div className="community-card">
              <h4>Join code</h4>
              <p><code>{detail.code}</code> {detail.codeEnabled === false ? <span className="community-badge">Enrollment closed</span> : <span className="community-badge">Enrollment open</span>}</p>
              <p className="community-muted">Students never receive this code from the API. Rotating it does not remove current members.</p>
              <div className="community-actions">
                <button className="secondary" onClick={rotateCode} disabled={action === 'rotate'}>
                  {action === 'rotate' ? 'Rotating…' : 'Rotate code'}
                </button>
                <button className="quiet" onClick={toggleEnrollment} disabled={action === 'toggle-code'}>
                  {detail.codeEnabled === false ? 'Reopen enrollment' : 'Close enrollment'}
                </button>
              </div>
            </div>
          )}

          <div className="community-card">
            <h4>{isTeacher || isAdmin ? 'Roster' : 'Classmates'}</h4>
            {!roster && <p className="community-muted">Loading roster…</p>}
            {roster && (isTeacher || isAdmin) && (
              <>
                <h5>Pending requests ({roster.pending.length})</h5>
                {roster.pending.length === 0 && <p className="community-muted">No pending requests.</p>}
                {roster.pending.map((entry) => (
                  <div key={entry.userId} className="community-row">
                    <span>{entry.displayName}</span>
                    {isTeacher && (
                      <div className="community-actions">
                        <button className="primary" onClick={() => decideMembership(entry, 'approved')} disabled={action === `member:${entry.userId}`}>
                          Approve {entry.displayName}
                        </button>
                        <button className="quiet" onClick={() => decideMembership(entry, 'removed')} disabled={action === `member:${entry.userId}`}>
                          Decline {entry.displayName}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
                <h5>Approved students ({roster.approved.length})</h5>
                {roster.approved.length === 0 && <p className="community-muted">No approved students yet.</p>}
                {roster.approved.map((entry) => (
                  <div key={entry.userId} className="community-row">
                    <span>{entry.displayName} {entry.verified && <span className="community-badge">Verified</span>}</span>
                    {isTeacher && (
                      <button className="quiet" onClick={() => decideMembership(entry, 'removed')} disabled={action === `member:${entry.userId}`}>
                        Remove {entry.displayName}
                      </button>
                    )}
                  </div>
                ))}
                {isTeacher && roster.removed.length > 0 && (
                  <details>
                    <summary>Removed students ({roster.removed.length})</summary>
                    {roster.removed.map((entry) => (
                      <div key={entry.userId} className="community-row">
                        <span>{entry.displayName}</span>
                        <button className="quiet" onClick={() => decideMembership(entry, 'approved')}>Reinstate {entry.displayName}</button>
                      </div>
                    ))}
                  </details>
                )}
              </>
            )}
            {roster && isStudent && (
              <>
                {roster.approved.length === 0
                  ? <p className="community-muted">No approved classmates to show.</p>
                  : roster.approved.map((entry) => <div key={entry.userId} className="community-row"><span>{entry.displayName}</span></div>)}
                <p className="community-muted">Only approved member names are shown. Pending students and absence information are never listed here.</p>
              </>
            )}
          </div>

          {isTeacher && (
            <form className="community-card" onSubmit={postAnnouncement}>
              <h4>Post an announcement</h4>
              <label htmlFor="announcement-title">Announcement title</label>
              <input id="announcement-title" required maxLength={120} value={announcementTitle} onChange={(event) => setAnnouncementTitle(event.target.value)} />
              <label htmlFor="announcement-body">Announcement</label>
              <textarea id="announcement-body" required maxLength={4000} value={announcementBody} onChange={(event) => setAnnouncementBody(event.target.value)} />
              <button className="primary" disabled={action === 'announcement'}>
                {action === 'announcement' ? 'Posting…' : 'Post announcement'}
              </button>
            </form>
          )}

          {!isAdmin && (
            <form className="community-card" onSubmit={postDiscussion}>
              <h4>Start a class discussion</h4>
              <label htmlFor="discussion-body">Discussion message</label>
              <textarea id="discussion-body" required maxLength={4000} value={discussionBody} onChange={(event) => setDiscussionBody(event.target.value)} />
              <button className="primary" disabled={action === 'discussion'}>
                {action === 'discussion' ? 'Posting…' : 'Post discussion'}
              </button>
            </form>
          )}

          <div className="community-card">
            <h4>Class posts</h4>
            {posts.length === 0 && <p className="community-muted">No announcements or discussions yet.</p>}
            {posts.map((post) => (
              <article key={post.id} className="community-card">
                <div className="community-row">
                  <div>
                    <h5>{post.title || (post.kind === 'announcement' ? 'Announcement' : 'Discussion')}</h5>
                    <p className="community-muted">{post.author.displayName} · {when(post.createdAt)} · {post.kind}</p>
                  </div>
                  {post.reportedByMe && <span className="community-badge">Reported</span>}
                </div>
                <p className="community-post-body">{post.body}</p>
                <div className="community-actions">
                  {post.canDelete && (
                    <button className="quiet" onClick={() => deletePost(post)} disabled={action === `delete:${post.id}`}>
                      {action === `delete:${post.id}` ? 'Deleting…' : 'Delete post'}
                    </button>
                  )}
                  {isStudent && !post.isOwn && !post.reportedByMe && (
                    <button className="quiet" onClick={() => setReportingPost(reportingPost === post.id ? null : post.id)}>
                      {reportingPost === post.id ? 'Close report form' : 'Report post'}
                    </button>
                  )}
                </div>
                {reportingPost === post.id && (
                  <ReportForm post={post} onClose={() => setReportingPost(null)} onSent={sentReport} />
                )}
              </article>
            ))}
          </div>

          {isTeacher && (
            <div className="community-card">
              <h4>Moderation reports</h4>
              {reportsError && <p className="community-error" role="alert">{reportsError}</p>}
              {!reportsError && reports.length === 0 && <p className="community-muted">No reports for this class.</p>}
              {reports.map((report) => (
                <article key={report.id} className="community-card">
                  <div className="community-row">
                    <h5>{REPORT_REASONS.find((entry) => entry.value === report.reason)?.label ?? report.reason}</h5>
                    <span className="community-badge">{report.status}</span>
                  </div>
                  {report.details && <p>{report.details}</p>}
                  {report.post && (
                    <div className="community-card">
                      <p className="community-muted">{report.post.author.displayName} · {report.post.kind}{report.post.deleted ? ' · removed' : ''}</p>
                      {report.post.title && <p><strong>{report.post.title}</strong></p>}
                      <p className="community-post-body">{report.post.body}</p>
                    </div>
                  )}
                  {report.status === 'open' && (
                    <div className="community-actions">
                      <button className="secondary" onClick={() => resolveReport(report, false)} disabled={action === `report:${report.id}`}>
                        Mark reviewed
                      </button>
                      <button className="quiet" onClick={() => resolveReport(report, true)} disabled={action === `report:${report.id}`}>
                        Remove post
                      </button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>
      )}
    </section>
  );
}
