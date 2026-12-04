import { useEffect, useState } from 'react';
import { api } from './api';
import type { Viewer } from './api';

interface ScheduleEvent {
  classId: string;
  title: string;
  subject: string;
  period: string;
  teacher: { id: string; displayName: string } | null;
  start: string;
  end: string;
  day: string;
  timeZone: string;
  status: 'now' | 'upcoming' | 'ended';
}
interface ScheduleData {
  asOf: string;
  timeZone: string;
  date: string;
  now: ScheduleEvent | null;
  next: ScheduleEvent | null;
  today: ScheduleEvent[];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'The schedule could not be loaded. Please try again.';
}

function dayLabel(day: string, today: string): string {
  if (day === today) return 'Today';
  const [year, month, date] = day.split('-').map(Number);
  if (!year || !month || !date) return day;
  return new Date(year, month - 1, date, 12).toLocaleDateString(undefined, {
    weekday: 'long', month: 'short', day: 'numeric'
  });
}

function statusLabel(status: ScheduleEvent['status']): string {
  if (status === 'now') return 'Now';
  if (status === 'ended') return 'Ended';
  return 'Upcoming';
}

export function SchedulePanel({ user }: { user: Viewer }) {
  const [schedule, setSchedule] = useState<ScheduleData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (user.role !== 'student' && user.role !== 'teacher') {
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    let first = true;
    async function load() {
      if (first) setLoading(true);
      try {
        const result = await api<{ item: ScheduleData }>('/schedule');
        if (!cancelled) {
          setSchedule(result.item);
          setError('');
        }
      } catch (failure) {
        if (!cancelled) setError(messageOf(failure));
      } finally {
        first = false;
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    // Recompute at time boundaries and when a sleeping tab wakes.
    const timer = window.setInterval(() => { void load(); }, 60_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [user.role, version]);

  if (user.role === 'parent') {
    return (
      <section className="community-panel">
        <p className="community-eyebrow">SCHEDULE</p>
        <h2>Now / Next</h2>
        <p className="community-muted">
          Parent accounts do not receive a general class schedule. An approved guardian link may show permitted
          information for your own child in the family view.
        </p>
      </section>
    );
  }

  if (user.role === 'admin') {
    return (
      <section className="community-panel">
        <p className="community-eyebrow">SCHEDULE</p>
        <h2>Now / Next</h2>
        <p className="community-muted">
          Personal schedules are private to students and teachers. Staff oversight does not include a student’s
          timetable.
        </p>
      </section>
    );
  }

  return (
    <section className="community-panel">
      <div className="community-row">
        <div>
          <p className="community-eyebrow">PRIVATE TO YOU</p>
          <h2>Now / Next</h2>
          <p className="community-muted">
            Built only from the class sections you have joined and the meeting times teachers entered. This is not
            attendance, a location, or an official school calendar.
          </p>
        </div>
        <button className="secondary" onClick={() => setVersion((value) => value + 1)} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {error && <p className="community-error" role="alert">{error}</p>}
      {loading && !schedule && <p className="community-muted" role="status">Loading your schedule…</p>}

      {schedule && (
        <>
          <p className="community-muted">
            School time zone: {schedule.timeZone} · checked {new Date(schedule.asOf).toLocaleTimeString(undefined, {
              timeZone: schedule.timeZone, hour: 'numeric', minute: '2-digit'
            })}
          </p>

          <div className="community-grid">
            <section className="community-card" aria-live="polite">
              <p className="community-eyebrow">NOW</p>
              {schedule.now ? (
                <>
                  <h3>{schedule.now.title}</h3>
                  <p>{schedule.now.subject} · {schedule.now.period}</p>
                  <p className="community-muted">Ends at {schedule.now.end} · {schedule.now.timeZone}</p>
                  {schedule.now.teacher && <p className="community-muted">Teacher: {schedule.now.teacher.displayName}</p>}
                </>
              ) : (
                <>
                  <h3>No class scheduled right now</h3>
                  <p className="community-muted">
                    {schedule.today.length > 0
                      ? 'Today’s configured classes have ended or have not started yet.'
                      : 'No configured class meeting times for today.'}
                  </p>
                </>
              )}
            </section>

            <section className="community-card">
              <p className="community-eyebrow">NEXT</p>
              {schedule.next ? (
                <>
                  <h3>{schedule.next.title}</h3>
                  <p>{dayLabel(schedule.next.day, schedule.date)} · {schedule.next.start}–{schedule.next.end}</p>
                  <p className="community-muted">{schedule.next.subject} · {schedule.next.period}</p>
                  {schedule.next.teacher && <p className="community-muted">Teacher: {schedule.next.teacher.displayName}</p>}
                </>
              ) : (
                <>
                  <h3>No upcoming class configured</h3>
                  <p className="community-muted">No meeting times were found in the next two weeks.</p>
                </>
              )}
            </section>
          </div>

          <div className="community-card">
            <h3>Today</h3>
            {schedule.today.length === 0 ? (
              <p className="community-muted">
                No class meeting times are configured for today. If this looks wrong, ask your teacher to add the
                section’s times; the app does not guess an official bell schedule.
              </p>
            ) : (
              schedule.today.map((event, index) => (
                <div key={`${event.classId}-${event.start}-${index}`} className="community-row">
                  <div>
                    <strong>{event.title}</strong>
                    <p className="community-muted">{event.start}–{event.end} · {event.subject} · {event.period}</p>
                  </div>
                  <span className="community-badge">{statusLabel(event.status)}</span>
                </div>
              ))
            )}
          </div>

          <p className="community-muted">
            Your schedule stays private by default. It never shows a room, GPS location, presence, or whether a
            classmate is absent.
          </p>
        </>
      )}
    </section>
  );
}
