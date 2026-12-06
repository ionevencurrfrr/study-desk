import {useEffect, useRef, useState, type ReactNode} from 'react';
import {Swords, MessageCircle, BookOpen, ClipboardList} from 'lucide-react';
import {api} from './api';
import {SchoolAnnouncements} from './SchoolAnnouncements';
import {useBrand} from '../brand/brand';
import type {ScreenProps, ScheduleData, Homework, StudySet, ChallengeView, Classroom, ClassPost} from './types';
import {settle} from './types';
import {windowProgress, clockLabel, greeting, dueLabel} from './today-time';

interface TodayData {
  schedule: ScheduleData | null;
  homework: Homework[];
  sets: StudySet[];
  invites: ChallengeView[];
  classes: Classroom[];
  post: (ClassPost & {className: string}) | null;
}

function sourceLabel(set: StudySet, userId: string) {
  if (set.ownerId === userId) return 'your set';
  if (set.access === 'class') return 'teacher-shared';
  if (set.access === 'shared') return `shared by ${set.owner?.displayName ?? 'a friend'}`;
  return set.access;
}

function workStatus(h: Homework) {
  if (h.feedback.length) return 'Teacher reviewed';
  if (h.submission?.received || h.submitted) return 'Submission received';
  if (h.done) return 'Marked done by you';
  return 'Not started';
}

/** Approved student Today (designs 03 + teacher-quiz-v2), wired to real routes. */
export function StudentToday({user, onNavigate, children}: ScreenProps & {children?: ReactNode}) {
  const brand = useBrand();
  const [data, setData] = useState<TodayData | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [, setTick] = useState(0);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  useEffect(() => { const t = window.setInterval(() => setTick((n) => n + 1), 30_000); return () => window.clearInterval(t); }, []);
  useEffect(() => {
    (async () => {
      const r = await settle({
        schedule: api<{item: ScheduleData}>('/schedule').catch(() => null),
        homework: api<{items: Homework[]}>('/homework?view=all'),
        sets: api<{items: StudySet[]}>('/sets'),
        invites: user.verified ? api<{items: ChallengeView[]}>('/challenges?box=incoming&status=pending').catch(() => ({items: []})) : Promise.resolve({items: [] as ChallengeView[]}),
        classes: api<{items: Classroom[]}>('/classes').catch(() => ({items: []}))
      });
      const classes = (r.classes?.items ?? []).filter((c) => c.membershipStatus === 'approved' && !c.archived);
      let post: TodayData['post'] = null;
      for (const c of classes.slice(0, 3)) {
        try {
          const posts = await api<{items: ClassPost[]}>(`/classes/${c.id}/posts?limit=5`);
          const found = posts.items.find((p) => p.kind === 'discussion' && !p.isOwn) ?? posts.items[0];
          if (found) { post = {...found, className: c.title}; break; }
        } catch { /* class feed unavailable; leave it out */ }
      }
      if (!alive.current) return;
      setErrors(r.errors);
      setData({schedule: r.schedule?.item ?? null, homework: r.homework?.items ?? [], sets: r.sets?.items ?? [], invites: r.invites?.items ?? [], classes, post});
    })();
  }, [user.id]);

  const now = data?.schedule?.now ?? null, next = data?.schedule?.next ?? null;
  const progress = now ? windowProgress(now.start, now.end, now.timeZone) : null;
  const assigned = (data?.homework ?? []).filter((h) => h.kind === 'class' && !h.submitted && !h.submission?.received && !h.feedback.length)
    .sort((a, b) => (a.dueDate + (a.dueTime ?? '')).localeCompare(b.dueDate + (b.dueTime ?? '')));
  const recent = [...(data?.sets ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 2);
  const today = new Date().toLocaleDateString(undefined, {weekday: 'long', month: 'long', day: 'numeric'});

  return (
    <div className="today">
      <header className="today-head">
        <p className="today-crumb">{brand.schoolName ?? brand.productName} / Your day</p>
        <h1>Your day, together.</h1>
        <p className="today-greeting"><strong>{greeting()}, {user.displayName}.</strong> <span>{today}</span> · Have a good day.</p>
      </header>
      {errors.length > 0 && <p className="community-error" role="alert">Some of today couldn’t load: {errors[0]}</p>}
      {!data && <p role="status">Loading your day…</p>}
      {data && <div className="today-grid">
        <div className="today-main">
          <section className="today-now" aria-labelledby="today-now-title">
            {now && progress ? <>
              <div className="today-now-top"><span className="today-now-label">SCHEDULED NOW</span>{now.period && <span className="today-chip">{now.period}</span>}</div>
              <div className="today-now-body">
                <div><h2 id="today-now-title">{now.title}</h2><p>{now.teacher?.displayName ? `${now.teacher.displayName} · ` : ''}ends at {clockLabel(now.end)}</p></div>
                <div className="today-countdown"><strong>{progress.remaining}</strong><small>min left in this period</small></div>
              </div>
              <div className="today-progress" role="progressbar" aria-label="Class period progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress.fraction * 100)}><span style={{width: `${progress.fraction * 100}%`}} /></div>
            </> : <>
              <span className="today-now-label">RIGHT NOW</span>
              <h2 id="today-now-title">{data.schedule ? 'No class scheduled right now.' : 'No class times yet.'}</h2>
              <p>{data.schedule ? 'Times come only from your approved classes’ configured meeting times.' : 'Times appear after a teacher sets meeting times for a class you’ve been approved to join. Nothing here is guessed.'}</p>
            </>}
            {next && <div className="today-next"><span>UP NEXT</span><strong>{next.title}</strong><span className="today-next-time">{next.day !== data.schedule?.date ? `${next.day} · ` : ''}{clockLabel(next.start)} →</span></div>}
            <button className="today-timetable" onClick={() => onNavigate('schedule')}>See your timetable and personal class list</button>
          </section>
          <p className="today-footnote">A class schedule doesn’t show physical attendance or where anyone is. No letter-day rotation is shown until a school-confirmed calendar is connected.</p>


          <section aria-labelledby="today-assigned-title">
            <h2 id="today-assigned-title" className="today-section-title">Assigned to you</h2>
            {assigned.length === 0 ? <p className="community-muted">No open class assignments right now.</p> : assigned.slice(0, 2).map((h) => (
              <article key={h.id} className="today-assigned">
                <div className="today-assigned-top"><span className="today-tag">TEACHER-ASSIGNED</span><span className="today-status">{workStatus(h)}</span></div>
                <h3>{h.title}</h3>
                <p>{[h.className ?? h.subject, 'assigned by your teacher'].filter(Boolean).join(' · ')}</p>
                <p><strong>{dueLabel(h.dueStatus, h.dueDate, h.dueTime)}</strong></p>
                <button className="primary" onClick={() => onNavigate('homework')}><ClipboardList size={16} aria-hidden="true" />Open assignment →</button>
                <small>This is an assignment, separate from optional study and friend challenges. Opening it doesn’t complete it.</small>
              </article>
            ))}
            {assigned.length > 2 && <button className="quiet" onClick={() => onNavigate('homework')}>See all {assigned.length} open assignments</button>}
          </section>

          {children}

          <section aria-labelledby="today-study-title">
            <div className="today-section-row"><h2 id="today-study-title" className="today-section-title">Pick up studying</h2><span className="today-kicker">YOUR MATERIAL</span></div>
            {recent.length === 0 ? <div className="today-empty"><p>No study sets yet. Make one from your notes or open a set your teacher shares.</p><button className="secondary" onClick={() => onNavigate('library')}>Open study library</button></div> : recent.map((s) => (
              <article key={s.id} className="today-set">
                <span className="today-set-icon" aria-hidden="true">Aa</span>
                <div><h3>{s.title}</h3><p>{[s.subject, sourceLabel(s, user.id), `${s.cards.length} cards`].filter(Boolean).join(' · ')}</p></div>
                <button className="primary" onClick={() => onNavigate('library', {setId: s.id})}><BookOpen size={16} aria-hidden="true" />Study</button>
              </article>
            ))}
          </section>
        </div>

        <aside className="today-side" aria-label="Your people">
          <SchoolAnnouncements />
          <section aria-labelledby="today-buddy-title">
            <h2 id="today-buddy-title" className="today-section-title">Better with a buddy</h2>
            {data.invites.length ? data.invites.slice(0, 2).map((c) => (
              <article key={c.id} className="today-invite">
                <p className="today-vs"><span>{c.creator.displayName.slice(0, 1)}</span> vs <span className="me">ME</span></p>
                <h3>{c.creator.displayName} challenged you.</h3>
                <p>{c.set.title} · head-to-head practice. Same questions. Your own pace.</p>
                <button className="secondary" onClick={() => onNavigate('challenges', {challengeId: c.id})}><Swords size={16} aria-hidden="true" />View challenge →</button>
                <small>An invitation, not a live match.</small>
              </article>
            )) : <div className="today-invite today-invite--empty"><p>No challenge invitations right now.</p><button className="secondary" onClick={() => onNavigate('challenges')}><Swords size={16} aria-hidden="true" />Challenge a friend</button></div>}
          </section>
          <section aria-labelledby="today-class-title">
            <h2 id="today-class-title" className="today-section-title">From your class</h2>
            {data.post ? <article className="today-post">
              <p className="today-post-meta"><strong>{data.post.author.displayName}</strong> · {data.post.className}</p>
              <p className="today-bubble">{data.post.title ? `${data.post.title} — ` : ''}{data.post.body}</p>
              <button className="quiet" onClick={() => onNavigate('classroom', {classId: data.post!.classId})}><MessageCircle size={16} aria-hidden="true" />Join the conversation →</button>
            </article> : <p className="community-muted">{data.classes.length ? 'No class conversations yet.' : 'Join a class with your teacher’s code to see class conversations.'}</p>}
            <p className="today-footnote">Class posts stay within the approved class.</p>
          </section>
        </aside>
      </div>}
    </div>
  );
}
