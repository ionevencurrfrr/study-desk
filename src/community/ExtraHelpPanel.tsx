import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
  Bell, CalendarClock, CheckCircle2, Clock, Info, MapPin, Pencil, RefreshCw, Users, X
} from 'lucide-react';
import { api } from './api';
import type { Viewer } from './api';

interface TeacherRef {
  id: string;
  displayName: string;
}

interface ExtraHelpSession {
  id: string;
  classId: string;
  classTitle: string;
  teacher: TeacherRef;
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  startsAt: string;
  endsAt: string;
  timeZone: string;
  location: string;
  note: string;
  status: 'scheduled' | 'cancelled';
  version: number;
  myRsvp: boolean;
  attendeeCount?: number;
}

interface FollowEntry {
  classId: string;
  following: boolean;
}

interface ExtraHelpPreferences {
  reminders: boolean;
  rsvpUpdates: boolean;
}

interface ExtraHelpNotice {
  id: string;
  sessionId: string;
  classId: string;
  kind: string;
  title: string;
  text: string;
  createdAt: string;
  expiresAt: string;
}

interface Attendee {
  id: string;
  displayName: string;
}

interface ClassroomOption {
  id: string;
  title: string;
  archived?: boolean;
}

interface ExtraHelpListResponse {
  items: ExtraHelpSession[];
  follows: FollowEntry[];
  preferences: ExtraHelpPreferences;
  notice?: string;
  truncated?: boolean;
  limit?: number;
}

interface NoticeResponse {
  items: ExtraHelpNotice[];
  notice?: string;
}

interface PushConfigResponse {
  configured: boolean;
  notice?: string;
}

interface SessionForm {
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  location: string;
  note: string;
}

interface SessionPayload extends SessionForm {
  expectedVersion?: number;
}

type ConfirmState =
  | {
      kind: 'publish' | 'edit';
      classId: string;
      className: string;
      sessionId?: string;
      payload: SessionPayload;
    }
  | { kind: 'cancel'; session: ExtraHelpSession };

const EMPTY_FORM: SessionForm = {
  title: '',
  date: '',
  startTime: '',
  endTime: '',
  location: '',
  note: ''
};

const EMPTY_PREFERENCES: ExtraHelpPreferences = { reminders: false, rsvpUpdates: false };

const NOTICE_LABELS: Record<string, string> = {
  published: 'New session',
  changed: 'Session changed',
  cancelled: 'Session cancelled',
  rsvp: 'RSVP update',
  reminder: 'Reminder'
};

function messageOf(error: unknown, fallback = 'That action could not be completed.'): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function normalizePreferences(value: Partial<ExtraHelpPreferences> | null | undefined): ExtraHelpPreferences {
  return {
    reminders: value?.reminders === true,
    rsvpUpdates: value?.rsvpUpdates === true
  };
}

function normalizeSession(raw: ExtraHelpSession): ExtraHelpSession {
  return {
    ...raw,
    title: typeof raw.title === 'string' ? raw.title : '',
    date: typeof raw.date === 'string' ? raw.date : '',
    startTime: typeof raw.startTime === 'string' ? raw.startTime : '',
    endTime: typeof raw.endTime === 'string' ? raw.endTime : '',
    location: typeof raw.location === 'string' ? raw.location : '',
    note: typeof raw.note === 'string' ? raw.note : '',
    status: raw.status === 'cancelled' ? 'cancelled' : 'scheduled',
    myRsvp: raw.myRsvp === true,
    version: typeof raw.version === 'number' ? raw.version : 0
  };
}

/**
 * A missing or unparseable calendar date stays visibly missing. We never fill
 * a date from the current day or from a best guess.
 */
function dateLabel(value: string): string {
  if (!value) return 'Date not provided';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day, 12));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return value;
  }
  return parsed.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC'
  });
}

function timeLabel(start: string, end: string): string {
  if (!start && !end) return 'Time not provided';
  if (!start) return `Ends ${end}`;
  if (!end) return `Starts ${start}`;
  return `${start}–${end}`;
}

function createdLabel(value: string): string {
  if (!value) return '';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
}

function hasStarted(session: ExtraHelpSession): boolean {
  if (!session.startsAt) return false;
  const startsAt = Date.parse(session.startsAt);
  return !Number.isNaN(startsAt) && startsAt <= Date.now();
}

function accessProblem(message: string): boolean {
  return /(approved|verified|permission|access|not allowed|not authorized|not permitted|only the teacher|owns this class|class not found|no longer|revoked|archived)/i.test(message);
}

function Dialog({
  title, children, confirmLabel, busy, error, onConfirm, onClose
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  busy: boolean;
  error: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <div className="community-dialog-backdrop">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="extra-help-dialog-title"
        className="community-dialog extra-help-dialog"
      >
        <div className="extra-help-dialog-head">
          <h2 id="extra-help-dialog-title">{title}</h2>
          <button
            type="button"
            className="quiet"
            aria-label="Close confirmation"
            disabled={busy}
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>
        {children}
        {error ? <p className="community-error" role="alert">{error}</p> : null}
        <div className="community-actions">
          <button type="button" className="primary" disabled={busy} onClick={onConfirm}>
            {busy ? 'Saving…' : confirmLabel}
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>
            Go back
          </button>
        </div>
      </section>
    </div>
  );
}

function SessionSummary({ payload }: { payload: SessionPayload }) {
  return (
    <dl className="extra-help-confirm-summary">
      <div><dt>Session</dt><dd>{payload.title}</dd></div>
      <div><dt>Date</dt><dd>{dateLabel(payload.date)}</dd></div>
      <div><dt>Time</dt><dd>{timeLabel(payload.startTime, payload.endTime)}</dd></div>
      <div><dt>Time zone</dt><dd>America/New_York (Eastern)</dd></div>
      {payload.location ? <div><dt>Location</dt><dd>{payload.location}</dd></div> : null}
      {payload.note ? <div><dt>Note</dt><dd>{payload.note}</dd></div> : null}
    </dl>
  );
}

export function ExtraHelpPanel({ user }: { user: Viewer }) {
  const permitted = user.role === 'student' || user.role === 'teacher';
  const [items, setItems] = useState<ExtraHelpSession[]>([]);
  const [follows, setFollows] = useState<Record<string, boolean>>({});
  const [preferences, setPreferences] = useState<ExtraHelpPreferences | null>(null);
  const [preferenceDraft, setPreferenceDraft] = useState<ExtraHelpPreferences | null>(null);
  const [notices, setNotices] = useState<ExtraHelpNotice[]>([]);
  const [classes, setClasses] = useState<ClassroomOption[]>([]);
  const [selectedClass, setSelectedClass] = useState('');
  const [serverNotice, setServerNotice] = useState('');
  const [listLimit, setListLimit] = useState<number | null>(null);
  const [loading, setLoading] = useState(permitted);
  const [error, setError] = useState('');
  const [accessLost, setAccessLost] = useState(false);
  const [noticesError, setNoticesError] = useState('');
  const [classesError, setClassesError] = useState('');
  const [pushConfig, setPushConfig] = useState<PushConfigResponse | null>(null);
  const [pushLoading, setPushLoading] = useState(true);
  const [pushError, setPushError] = useState('');
  const [success, setSuccess] = useState('');
  const [form, setForm] = useState<SessionForm>({ ...EMPTY_FORM });
  const [editing, setEditing] = useState<{ id: string; version: number } | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState('');
  const [rsvpBusy, setRsvpBusy] = useState<string | null>(null);
  const [followBusy, setFollowBusy] = useState<string | null>(null);
  const [preferenceBusy, setPreferenceBusy] = useState(false);
  const [attendeesFor, setAttendeesFor] = useState<string | null>(null);
  const [attendees, setAttendees] = useState<{ items: Attendee[]; count: number } | null>(null);
  const [attendeesLoading, setAttendeesLoading] = useState(false);
  const [attendeesError, setAttendeesError] = useState('');
  const [attempt, setAttempt] = useState(0);

  const epoch = useRef(0);
  const alive = useRef(true);
  const identity = useRef(`${user.id}:${user.role}`);
  const attendeeSeq = useRef(0);

  useEffect(() => {
    alive.current = true;
    identity.current = `${user.id}:${user.role}`;
    const generation = ++epoch.current;
    attendeeSeq.current += 1;
    setAttendeesFor(null);
    setAttendees(null);
    setAttendeesError('');
    setConfirmState(null);
    setConfirmError('');
    setSuccess('');
    setServerNotice('');
    setListLimit(null);
    setError('');
    setAccessLost(false);
    setNoticesError('');
    setClassesError('');
    setItems([]);
    setNotices([]);
    setFollows({});
    setPreferences(null);
    setPreferenceDraft(null);
    setClasses([]);
    setForm({ ...EMPTY_FORM });
    setEditing(null);
    setPushConfig(null);
    setPushError('');

    if (!permitted) {
      setLoading(false);
      setPushLoading(false);
      return () => { alive.current = false; };
    }
    if (user.role !== 'teacher') setSelectedClass('');

    let disposed = false;
    setLoading(true);
    setPushLoading(true);

    const mainRequest = api<ExtraHelpListResponse>('/extra-help');
    const noticesRequest = api<NoticeResponse>('/extra-help/notifications');
    const pushRequest = api<PushConfigResponse>('/push/config');
    const classRequest: Promise<{ items: ClassroomOption[] } | null> = user.role === 'teacher'
      ? api<{ items: ClassroomOption[] }>('/classes')
      : Promise.resolve(null);

    Promise.allSettled([mainRequest, noticesRequest, pushRequest, classRequest]).then((results) => {
      if (!alive.current || disposed || generation !== epoch.current) return;
      const [mainResult, noticeResult, pushResult, classResult] = results;

      if (mainResult.status === 'fulfilled') {
        const list = Array.isArray(mainResult.value?.items) ? mainResult.value.items.map(normalizeSession) : [];
        setItems(list);
        const followsNext: Record<string, boolean> = {};
        if (Array.isArray(mainResult.value?.follows)) {
          for (const entry of mainResult.value.follows) {
            if (entry && typeof entry.classId === 'string') followsNext[entry.classId] = entry.following === true;
          }
        }
        setFollows(followsNext);
        const loadedPreferences = normalizePreferences(mainResult.value?.preferences);
        setPreferences(loadedPreferences);
        setPreferenceDraft(loadedPreferences);
        setServerNotice(typeof mainResult.value?.notice === 'string' ? mainResult.value.notice : '');
        setListLimit(mainResult.value?.truncated === true && typeof mainResult.value.limit === 'number'
          ? mainResult.value.limit
          : null);

        if (noticeResult.status === 'fulfilled') {
          setNotices(Array.isArray(noticeResult.value?.items) ? noticeResult.value.items : []);
        } else {
          setNotices([]);
          setNoticesError(messageOf(noticeResult.reason, 'Notices could not be loaded.'));
        }

        if (user.role === 'teacher') {
          if (classResult.status === 'fulfilled' && classResult.value) {
            const list = (Array.isArray(classResult.value.items) ? classResult.value.items : [])
              .filter((classroom) => classroom && classroom.archived !== true);
            setClasses(list);
            setSelectedClass((current) =>
              current && list.some((classroom) => classroom.id === current) ? current : ''
            );
          } else if (classResult.status === 'rejected') {
            setClassesError(messageOf(classResult.reason, 'Your classes could not be loaded.'));
            setSelectedClass('');
          }
        }
      } else {
        const message = messageOf(mainResult.reason, 'Extra help could not be loaded.');
        setError(message);
        setNotices([]);
        setNoticesError('');
        setSelectedClass('');
        setAccessLost(accessProblem(message));
      }

      if (pushResult.status === 'fulfilled') {
        setPushConfig({
          configured: pushResult.value?.configured === true,
          notice: typeof pushResult.value?.notice === 'string' ? pushResult.value.notice : undefined
        });
      } else {
        setPushError(messageOf(pushResult.reason, 'Browser delivery status could not be checked.'));
      }

      setLoading(false);
      setPushLoading(false);
    });

    return () => {
      disposed = true;
      alive.current = false;
    };
  }, [attempt, permitted, user.id, user.role]);

  // Refresh notices without resetting an in-progress teacher form.
  useEffect(() => {
    if (!permitted) return;
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void refreshNotices();
    };
    const timer = window.setInterval(refreshWhenVisible, 60_000);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [permitted, user.id, user.role]);

  async function refreshNotices() {
    const generation = epoch.current;
    const me = identity.current;
    try {
      const response = await api<NoticeResponse>('/extra-help/notifications');
      if (!alive.current || identity.current !== me || generation !== epoch.current) return;
      setNotices(Array.isArray(response.items) ? response.items : []);
      setNoticesError('');
    } catch (failure) {
      if (!alive.current || identity.current !== me || generation !== epoch.current) return;
      setNoticesError(messageOf(failure, 'Notices could not be refreshed.'));
    }
  }

  function hideAfterAccessLoss(message: string) {
    setItems([]);
    setNotices([]);
    setFollows({});
    setPreferences(null);
    setPreferenceDraft(null);
    setClasses([]);
    setSelectedClass('');
    setEditing(null);
    setConfirmState(null);
    setAttendeeForSafe(null);
    setAccessLost(true);
    setError(message);
  }

  function setAttendeeForSafe(value: string | null) {
    attendeeSeq.current += 1;
    setAttendeesFor(value);
    setAttendees(null);
    setAttendeesError('');
    setAttendeesLoading(false);
  }

  async function toggleRsvp(session: ExtraHelpSession, attending: boolean) {
    if (rsvpBusy) return;
    const me = identity.current;
    setRsvpBusy(session.id);
    setError('');
    setSuccess('');
    try {
      const response = await api<{ item: ExtraHelpSession | null; attending: boolean }>(
        `/extra-help/${session.id}/rsvp`,
        { attending },
        'POST'
      );
      if (!alive.current || identity.current !== me) return;
      if (response.item === null) {
        hideAfterAccessLoss(
          'Your RSVP was removed, but this class is no longer available to you. Its sessions and notices are hidden. Contact your teacher if this is unexpected.'
        );
        return;
      }
      const updated = normalizeSession(response.item);
      setItems((current) => current.map((entry) => (entry.id === updated.id ? updated : entry)));
      setSuccess(
        response.attending
          ? `RSVP saved for ${updated.title}. You plan to attend; this is not attendance or a reserved place.`
          : `RSVP removed from ${updated.title}. You are no longer on the planning list.`
      );
      await refreshNotices();
    } catch (failure) {
      if (!alive.current || identity.current !== me) return;
      const message = messageOf(failure, 'RSVP could not be saved.');
      if (accessProblem(message)) hideAfterAccessLoss(message);
      else setError(message);
    } finally {
      if (alive.current && identity.current === me) setRsvpBusy(null);
    }
  }

  async function toggleFollow(classId: string, classTitle: string, following: boolean) {
    if (followBusy) return;
    const me = identity.current;
    setFollowBusy(classId);
    setError('');
    setSuccess('');
    try {
      const response = await api<{ item: FollowEntry }>(
        `/classes/${classId}/extra-help-follow`,
        { following },
        'POST'
      );
      if (!alive.current || identity.current !== me) return;
      if (!response.item || typeof response.item.following !== 'boolean') {
        setError('The follow choice was not confirmed. Refresh Extra help before trying again.');
        return;
      }
      setFollows((current) => ({ ...current, [response.item.classId]: response.item.following }));
      setSuccess(
        response.item.following
          ? `Following updates for ${classTitle}. This only sends change notices; it does not RSVP you.`
          : `Stopped following updates for ${classTitle}.`
      );
    } catch (failure) {
      if (!alive.current || identity.current !== me) return;
      const message = messageOf(failure, 'The follow choice could not be saved.');
      if (accessProblem(message)) hideAfterAccessLoss(message);
      else setError(message);
    } finally {
      if (alive.current && identity.current === me) setFollowBusy(null);
    }
  }

  async function savePreferences() {
    if (preferenceBusy || !preferenceDraft) return;
    const me = identity.current;
    const body: ExtraHelpPreferences = {
      reminders: preferenceDraft.reminders === true,
      rsvpUpdates: user.role === 'student' ? false : preferenceDraft.rsvpUpdates === true
    };
    setPreferenceBusy(true);
    setError('');
    setSuccess('');
    try {
      const response = await api<{ item: ExtraHelpPreferences }>(
        '/extra-help/preferences',
        body,
        'PATCH'
      );
      if (!alive.current || identity.current !== me) return;
      const saved = normalizePreferences(response.item);
      setPreferences(saved);
      setPreferenceDraft(saved);
      setSuccess(
        saved.reminders || saved.rsvpUpdates
          ? 'Extra-help preferences saved. These are in-app choices; they do not turn on browser notifications.'
          : 'Extra-help preferences saved. Session reminders and RSVP-change alerts are off. Following updates stays separate.'
      );
    } catch (failure) {
      if (!alive.current || identity.current !== me) return;
      const message = messageOf(failure, 'Preferences could not be saved.');
      if (accessProblem(message)) hideAfterAccessLoss(message);
      else setError(message);
    } finally {
      if (alive.current && identity.current === me) setPreferenceBusy(false);
    }
  }

  function chooseClass(next: string) {
    setSelectedClass(next);
    setForm({ ...EMPTY_FORM });
    setEditing(null);
    setConfirmState(null);
    setConfirmError('');
    setSuccess('');
    setError('');
    setAttendeeForSafe(null);
  }

  function startEdit(session: ExtraHelpSession) {
    setSelectedClass(session.classId);
    setEditing({ id: session.id, version: session.version });
    setForm({
      title: session.title,
      date: session.date,
      startTime: session.startTime,
      endTime: session.endTime,
      location: session.location,
      note: session.note
    });
    setConfirmState(null);
    setConfirmError('');
    setSuccess('');
    setError('');
    setAttendeeForSafe(null);
  }

  function stopEditing() {
    setEditing(null);
    setForm({ ...EMPTY_FORM });
    setConfirmState(null);
    setConfirmError('');
  }

  function reviewForm(event: FormEvent) {
    event.preventDefault();
    setError('');
    setSuccess('');
    if (user.role !== 'teacher') return;
    const classroom = classes.find((entry) => entry.id === selectedClass);
    if (!classroom) {
      setError('Choose one of your classes before publishing extra help.');
      return;
    }
    const payload: SessionPayload = {
      title: form.title.trim(),
      date: form.date,
      startTime: form.startTime,
      endTime: form.endTime,
      location: form.location.trim(),
      note: form.note.trim()
    };
    if (!payload.title || !payload.date || !payload.startTime || !payload.endTime) {
      setError('Enter a title, date, start time and end time. A missing date is never filled in automatically.');
      return;
    }
    if (payload.endTime <= payload.startTime) {
      setError('End time must be after start time.');
      return;
    }
    if (editing) payload.expectedVersion = editing.version;
    setConfirmError('');
    setConfirmState({
      kind: editing ? 'edit' : 'publish',
      classId: classroom.id,
      className: classroom.title,
      sessionId: editing?.id,
      payload
    });
  }

  async function loadAttendees(session: ExtraHelpSession) {
    if (attendeesFor === session.id) {
      setAttendeeForSafe(null);
      return;
    }
    const me = identity.current;
    const generation = epoch.current;
    const sequence = ++attendeeSeq.current;
    setAttendeesFor(session.id);
    setAttendees(null);
    setAttendeesError('');
    setAttendeesLoading(true);
    try {
      const response = await api<{ items: Attendee[]; count: number }>(`/extra-help/${session.id}/attendees`);
      if (
        !alive.current ||
        identity.current !== me ||
        generation !== epoch.current ||
        sequence !== attendeeSeq.current
      ) return;
      setAttendees({
        items: Array.isArray(response.items) ? response.items : [],
        count: typeof response.count === 'number' ? response.count : 0
      });
    } catch (failure) {
      if (
        !alive.current ||
        identity.current !== me ||
        generation !== epoch.current ||
        sequence !== attendeeSeq.current
      ) return;
      setAttendeesError(messageOf(failure, 'The RSVP list could not be loaded.'));
    } finally {
      if (alive.current && identity.current === me && sequence === attendeeSeq.current) {
        setAttendeesLoading(false);
      }
    }
  }

  function requestCancel(session: ExtraHelpSession) {
    setConfirmError('');
    setConfirmState({ kind: 'cancel', session });
  }

  async function confirmAction() {
    if (!confirmState || confirmBusy) return;
    const me = identity.current;
    const pending = confirmState;
    setConfirmBusy(true);
    setConfirmError('');
    setError('');
    setSuccess('');
    try {
      let response: { item: ExtraHelpSession };
      if (pending.kind === 'cancel') {
        response = await api<{ item: ExtraHelpSession }>(
          `/extra-help/${pending.session.id}/cancel`,
          { expectedVersion: pending.session.version },
          'POST'
        );
      } else if (pending.kind === 'publish') {
        response = await api<{ item: ExtraHelpSession }>(
          `/classes/${pending.classId}/extra-help`,
          pending.payload,
          'POST'
        );
      } else {
        if (!pending.sessionId) throw new Error('Choose a session to edit before saving.');
        response = await api<{ item: ExtraHelpSession }>(
          `/extra-help/${pending.sessionId}`,
          pending.payload,
          'PATCH'
        );
      }
      if (!alive.current || identity.current !== me) return;
      if (!response.item) throw new Error('The server did not confirm the session change. Refresh Extra help before trying again.');
      const updated = normalizeSession(response.item);

      if (pending.kind === 'cancel') {
        setItems((current) => current.map((entry) => (entry.id === updated.id ? updated : entry)));
        setEditing((current) => (current?.id === updated.id ? null : current));
        setSuccess('Session cancelled. It is not an attendance record, and no one was marked present.');
      } else if (pending.kind === 'publish') {
        setItems((current) => [updated, ...current.filter((entry) => entry.id !== updated.id)]);
        setSelectedClass(updated.classId || pending.classId);
        setSuccess(`Session published for ${pending.className}. Approved students see it when they open Extra help.`);
      } else {
        setItems((current) => current.map((entry) => (entry.id === updated.id ? updated : entry)));
        setSuccess('Changes saved as a new session version. Existing RSVPs were kept, and former times no longer drive reminders.');
      }
      setForm({ ...EMPTY_FORM });
      setEditing(null);
      setConfirmState(null);
      setConfirmError('');
      await refreshNotices();
    } catch (failure) {
      if (!alive.current || identity.current !== me) return;
      const message = messageOf(failure, 'The session change could not be saved.');
      if (accessProblem(message)) {
        hideAfterAccessLoss(message);
      } else {
        setConfirmError(message);
      }
    } finally {
      if (alive.current && identity.current === me) setConfirmBusy(false);
    }
  }

  if (!permitted) {
    return (
      <section className="community-panel extra-help-panel" aria-labelledby="extra-help-heading">
        <h1 id="extra-help-heading">Extra help</h1>
        <p className="community-error" role="alert">
          Extra help is for approved students and the teachers who own their classes.
        </p>
      </section>
    );
  }

  // Clear the previous account immediately instead of flashing its sessions
  // for one paint while the reset effect runs.
  if (identity.current !== `${user.id}:${user.role}`) {
    return (
      <section className="community-panel extra-help-panel" aria-labelledby="extra-help-heading">
        <h1 id="extra-help-heading">Extra help</h1>
        <p role="status">Switching accounts…</p>
      </section>
    );
  }

  const activeSessions = items.filter((entry) => entry.status === 'scheduled');
  const cancelledSessions = items.filter((entry) => entry.status === 'cancelled');
  const visibleTeacherSessions = selectedClass
    ? items.filter((entry) => entry.classId === selectedClass)
    : [];
  const prefDirty = Boolean(
    preferenceDraft &&
    preferences &&
    (preferenceDraft.reminders !== preferences.reminders ||
      preferenceDraft.rsvpUpdates !== preferences.rsvpUpdates)
  );

  return (
    <section className="community-panel extra-help-panel" aria-labelledby="extra-help-heading">
      <header className="extra-help-head">
        <div>
          <p className="community-eyebrow">PLAN AHEAD · ASK FOR HELP</p>
          <h1 id="extra-help-heading">Extra help</h1>
          <p>
            {user.role === 'teacher'
              ? 'Publish sessions for a class you own and see which students plan to attend.'
              : 'See sessions from your approved classes. Follow updates, or separately RSVP to a session.'}
          </p>
          <div className="extra-help-head-badges">
            <span className="extra-help-pill"><CheckCircle2 size={15} /> RSVP is planning, not attendance</span>
            <span className="extra-help-pill"><Info size={15} /> {user.role === 'teacher' ? 'Owner-only RSVP list' : 'No public attendee roster'}</span>
          </div>
        </div>
        <button
          type="button"
          className="secondary extra-help-refresh"
          onClick={() => setAttempt((value) => value + 1)}
          disabled={loading}
        >
          <RefreshCw size={16} /> {loading ? 'Refreshing…' : 'Refresh extra help'}
        </button>
      </header>

      {loading ? (
        <section className="community-card extra-help-loading" aria-live="polite">
          <p role="status">Loading extra help…</p>
          <p className="community-muted">Checking sessions and notices allowed for your account.</p>
        </section>
      ) : null}

      {error ? (
        <div className="community-error extra-help-error" role="alert">
          <p>{error}</p>
          {accessLost ? (
            <p>Future sessions and notices are hidden until you refresh with restored access.</p>
          ) : null}
          <button className="secondary" type="button" onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </button>
        </div>
      ) : null}

      {success ? <p className="community-notice" role="status">{success}</p> : null}
      {serverNotice && !loading ? <details className="extra-help-explanation"><summary>About RSVPs &amp; reminders</summary><p className="community-muted">{serverNotice}</p></details> : null}

      {!loading && preferences ? (
        <div className="extra-help-layout">
          <div className="extra-help-main">
            {listLimit ? (
              <p className="community-muted extra-help-limit">
                Showing the next {listLimit} sessions. More sessions may exist outside this view.
              </p>
            ) : null}
            {user.role === 'student' ? (
              <>
                <section className="extra-help-section" aria-labelledby="extra-help-upcoming">
                  <div className="extra-help-section-head">
                    <div>
                      <h2 id="extra-help-upcoming">Upcoming extra help</h2>
                      <p className="community-muted">
                        Choose a session to let your teacher know you plan to come.
                      </p>
                    </div>
                  </div>
                  {!error && activeSessions.length === 0 ? (
                    <div className="community-empty">
                      <CalendarClock size={28} />
                      <p>No upcoming extra-help sessions are available from your approved classes yet.</p>
                    </div>
                  ) : null}
                  {activeSessions.length > 0 ? (
                    <div className="extra-help-classes">
                      {groupSessions(activeSessions).map((group) => (
                        <section className="extra-help-class" key={group.classId} aria-labelledby={`extra-help-class-${group.classId}`}>
                          <div className="extra-help-class-head">
                            <div>
                              <h3 id={`extra-help-class-${group.classId}`}>{group.classTitle}</h3>
                              <p className="community-muted">{group.teacherName}</p>
                            </div>
                            <label className="community-check extra-help-follow">
                              <input
                                type="checkbox"
                                aria-label={`Follow updates for ${group.classTitle}`}
                                checked={follows[group.classId] === true}
                                disabled={followBusy === group.classId}
                                onChange={(event) => {
                                  void toggleFollow(group.classId, group.classTitle, event.target.checked);
                                }}
                              />
                              <span>
                                <strong>{follows[group.classId] ? 'Following updates' : 'Follow updates'}</strong>
                                <small>Optional change notices. This is separate from RSVP.</small>
                              </span>
                            </label>
                          </div>
                          <div className="extra-help-session-list">
                            {group.sessions.map((session) => (
                              <SessionCard
                                key={session.id}
                                session={session}
                                mode="student"
                                rsvpBusy={rsvpBusy === session.id}
                                onRsvp={(attending) => void toggleRsvp(session, attending)}
                              />
                            ))}
                          </div>
                        </section>
                      ))}
                    </div>
                  ) : null}
                </section>

                {cancelledSessions.length > 0 ? (
                  <section className="extra-help-section" aria-labelledby="extra-help-cancelled">
                    <h2 id="extra-help-cancelled">Recent cancellations</h2>
                    <p className="community-muted">Kept visible so you do not plan around a cancelled session.</p>
                    <div className="extra-help-session-list">
                      {cancelledSessions.map((session) => (
                        <SessionCard key={session.id} session={session} mode="student" />
                      ))}
                    </div>
                  </section>
                ) : null}
              </>
            ) : (
              <>
                <section className="community-card extra-help-class-picker" aria-labelledby="extra-help-teacher-class">
                  <h2 id="extra-help-teacher-class">Your class</h2>
                  <p className="community-muted">
                    Only classes you own appear here. Publishing, editing, cancelling and the RSVP list are checked by
                    the server on every action.
                  </p>
                  {classesError ? <p className="community-error" role="alert">{classesError}</p> : null}
                  {classes.length === 0 && !classesError ? (
                    <p className="community-muted">You do not own an active class yet, so there is no class to publish for.</p>
                  ) : null}
                  {classes.length > 0 ? (
                    <>
                      <label htmlFor="extra-help-class">Class you own</label>
                      <select
                        id="extra-help-class"
                        value={selectedClass}
                        onChange={(event) => chooseClass(event.target.value)}
                      >
                        <option value="">Choose a class</option>
                        {classes.map((classroom) => (
                          <option key={classroom.id} value={classroom.id}>{classroom.title}</option>
                        ))}
                      </select>
                    </>
                  ) : null}
                  {!selectedClass && classes.length > 0 ? (
                    <p className="community-muted">Choose a class to see its sessions and publish extra help.</p>
                  ) : null}
                </section>

                {selectedClass ? (
                  <>
                    <section className="extra-help-section" aria-labelledby="extra-help-teacher-sessions">
                      <div className="extra-help-section-head">
                        <div>
                          <h2 id="extra-help-teacher-sessions">Published sessions</h2>
                          <p className="community-muted">
                            The RSVP list shows who plans to attend. It is not an attendance record.
                          </p>
                        </div>
                      </div>
                      {visibleTeacherSessions.length === 0 ? (
                        <div className="community-empty">
                          <CalendarClock size={28} />
                          <p>No extra-help sessions have been published for this class.</p>
                        </div>
                      ) : (
                        <div className="extra-help-session-list">
                          {visibleTeacherSessions.map((session) => (
                            <SessionCard
                              key={session.id}
                              session={session}
                              mode="teacher"
                              onEdit={() => startEdit(session)}
                              onCancel={() => requestCancel(session)}
                              attendeesOpen={attendeesFor === session.id}
                              attendeeState={attendeesFor === session.id ? {
                                loading: attendeesLoading,
                                error: attendeesError,
                                data: attendees
                              } : null}
                              onToggleAttendees={() => void loadAttendees(session)}
                            />
                          ))}
                        </div>
                      )}
                    </section>

                    <form
                      className="community-card extra-help-form"
                      aria-label={editing ? 'Edit extra help session' : 'Publish extra help session'}
                      onSubmit={reviewForm}
                    >
                      <div className="extra-help-form-head">
                        <div>
                          <h2>{editing ? 'Edit session' : 'Publish extra help'}</h2>
                          <p className="community-muted">
                            {editing
                              ? 'Saving creates a new version. Existing RSVPs stay; changed times replace old reminders.'
                              : 'This is a manual publish. Nothing is generated from a document or sent by email.'}
                          </p>
                        </div>
                        <span className="extra-help-timezone"><Clock size={15} /> America/New_York (Eastern)</span>
                      </div>
                      <label htmlFor="extra-help-title">Session title</label>
                      <input
                        id="extra-help-title"
                        value={form.title}
                        maxLength={120}
                        required
                        onChange={(event) => setForm({ ...form, title: event.target.value })}
                      />
                      <div className="extra-help-form-grid">
                        <div>
                          <label htmlFor="extra-help-date">Date</label>
                          <input
                            id="extra-help-date"
                            type="date"
                            value={form.date}
                            required
                            onChange={(event) => setForm({ ...form, date: event.target.value })}
                          />
                        </div>
                        <div>
                          <label htmlFor="extra-help-location">Location (optional)</label>
                          <input
                            id="extra-help-location"
                            value={form.location}
                            maxLength={160}
                            onChange={(event) => setForm({ ...form, location: event.target.value })}
                          />
                        </div>
                        <div>
                          <label htmlFor="extra-help-start">Start time (Eastern)</label>
                          <input
                            id="extra-help-start"
                            type="time"
                            step={60}
                            value={form.startTime}
                            required
                            onChange={(event) => setForm({ ...form, startTime: event.target.value })}
                          />
                        </div>
                        <div>
                          <label htmlFor="extra-help-end">End time (Eastern)</label>
                          <input
                            id="extra-help-end"
                            type="time"
                            step={60}
                            value={form.endTime}
                            required
                            onChange={(event) => setForm({ ...form, endTime: event.target.value })}
                          />
                        </div>
                      </div>
                      <label htmlFor="extra-help-note">Note for students (optional)</label>
                      <textarea
                        id="extra-help-note"
                        value={form.note}
                        maxLength={1000}
                        rows={3}
                        onChange={(event) => setForm({ ...form, note: event.target.value })}
                      />
                      <p className="community-muted extra-help-form-note">
                        Enter the actual school-time date and times. Dates are never guessed from today or from another class.
                      </p>
                      <div className="community-actions">
                        <button className="primary" type="submit" disabled={confirmBusy}>
                          {editing ? 'Review changes' : 'Review & publish'}
                        </button>
                        {editing ? (
                          <button className="secondary" type="button" onClick={stopEditing}>
                            Stop editing
                          </button>
                        ) : null}
                      </div>
                    </form>
                  </>
                ) : null}
              </>
            )}
          </div>

          <aside className="extra-help-side">
            <section className="community-card extra-help-preference-card" aria-labelledby="extra-help-preferences">
              <div className="extra-help-card-heading">
                <Bell size={18} />
                <h2 id="extra-help-preferences">Updates & reminders</h2>
              </div>
              <p className="community-muted">
                Choose your in-app reminders. Device notifications are set up separately in My account.
              </p>
              {preferenceDraft && preferences ? (
                <>
                  <label className="community-check">
                    <input
                      type="checkbox"
                      checked={preferenceDraft.reminders}
                      onChange={(event) => setPreferenceDraft({ ...preferenceDraft, reminders: event.target.checked })}
                    />
                    <span>
                      {user.role === 'teacher'
                        ? 'Remind me about sessions I publish'
                        : 'Remind me about sessions I RSVP’d to'}
                      <small>
                        Shows a reminder during the 30 minutes before the session.
                      </small>
                    </span>
                  </label>
                  {user.role === 'teacher' ? (
                    <label className="community-check">
                      <input
                        type="checkbox"
                        checked={preferenceDraft.rsvpUpdates}
                        onChange={(event) => setPreferenceDraft({ ...preferenceDraft, rsvpUpdates: event.target.checked })}
                      />
                      <span>
                        Tell me when students RSVP or withdraw
                        <small>Adds an in-app notice. It is not an attendance claim.</small>
                      </span>
                    </label>
                  ) : (
                    <p className="community-muted extra-help-pref-note">
                      Following a class keeps you updated without signing you up.
                    </p>
                  )}
                  <button
                    className="secondary"
                    type="button"
                    disabled={!prefDirty || preferenceBusy}
                    onClick={() => void savePreferences()}
                  >
                    {preferenceBusy ? 'Saving…' : 'Save preferences'}
                  </button>
                </>
              ) : (
                <p className="community-muted">Extra-help reminder choices could not be loaded.</p>
              )}
              <div className={`extra-help-delivery ${pushConfig?.configured ? 'is-configured' : ''}`}>
                <strong>
                  Browser delivery:{' '}
                  {pushLoading
                    ? 'checking…'
                    : pushError
                      ? 'status unavailable'
                      : pushConfig?.configured
                        ? 'may be available'
                        : 'not configured'}
                </strong>
                <p>
                  {pushLoading
                    ? 'Checking whether this server has browser notifications set up.'
                    : pushError
                      ? `${pushError} In-app notices still work here.`
                      : pushConfig?.configured
                        ? 'This server has browser notification support. On iPhone, delivery also requires installing StuddyBuddy on the Home Screen and allowing notifications. Set this device up under My account → Notifications; that step and real delivery can still fail. Extra-help choices stay separate, and no email is sent.'
                        : 'Device notifications are not set up yet. Updates appear here; no email is sent.'}
                </p>
              </div>
            </section>

            <section className="community-card extra-help-notices" aria-labelledby="extra-help-notices-heading">
              <div className="extra-help-card-heading">
                <Bell size={18} />
                <h2 id="extra-help-notices-heading">In-app notices</h2>
              </div>
              <p className="community-muted">
                {user.role === 'teacher'
                  ? 'RSVP updates and reminders for your sessions. Refreshes here every minute.'
                  : 'Changes, cancellations and reminders for your sessions. Refreshes here every minute.'}
              </p>
              {noticesError ? <p className="community-error" role="alert">{noticesError}</p> : null}
              {!noticesError && notices.length === 0 ? (
                <p className="community-muted">No extra-help notices yet.</p>
              ) : null}
              {notices.length > 0 ? (
                <ol className="extra-help-notice-list">
                  {notices.map((notice) => (
                    <li key={notice.id} className={`extra-help-notice is-${notice.kind}`}>
                      <span className="extra-help-notice-kind">{NOTICE_LABELS[notice.kind] ?? 'Update'}</span>
                      <strong>{notice.title}</strong>
                      <p>{notice.text}</p>
                      {createdLabel(notice.createdAt) ? (
                        <small>{createdLabel(notice.createdAt)}</small>
                      ) : null}
                    </li>
                  ))}
                </ol>
              ) : null}
            </section>
          </aside>
        </div>
      ) : null}

      {confirmState ? (
        <Dialog
          title={
            confirmState.kind === 'cancel'
              ? 'Cancel this extra-help session?'
              : confirmState.kind === 'edit'
                ? 'Save changes to this session?'
                : 'Publish this extra-help session?'
          }
          confirmLabel={confirmState.kind === 'cancel' ? 'Cancel session' : confirmState.kind === 'edit' ? 'Save changes' : 'Publish session'}
          busy={confirmBusy}
          error={confirmError}
          onConfirm={() => void confirmAction()}
          onClose={() => {
            if (!confirmBusy) {
              setConfirmState(null);
              setConfirmError('');
            }
          }}
        >
          {confirmState.kind === 'cancel' ? (
            <>
              <p>
                <strong>{confirmState.session.title}</strong> for {confirmState.session.classTitle}
              </p>
              <p>It will be marked cancelled for approved students. No attendance is recorded.</p>
              <p className="community-muted">
                Students who follow the class or RSVP’d will see an in-app cancellation notice when they open Extra help.
              </p>
            </>
          ) : (
            <>
              <p>
                {confirmState.kind === 'edit' ? 'Update' : 'Publish'} this session for{' '}
                <strong>{confirmState.className}</strong>?
              </p>
              <SessionSummary payload={confirmState.payload} />
              <p className="community-muted">
                {confirmState.kind === 'edit'
                  ? 'Existing RSVPs stay in place. Students who follow the class or RSVP’d will see the new version in their in-app notices.'
                  : 'Publishing makes the session visible to approved students in this class. Following and RSVP remain separate choices for students.'}
              </p>
            </>
          )}
        </Dialog>
      ) : null}
    </section>
  );
}

function groupSessions(sessions: ExtraHelpSession[]) {
  const groups = new Map<string, {
    classId: string;
    classTitle: string;
    teacherName: string;
    sessions: ExtraHelpSession[];
  }>();
  for (const session of sessions) {
    const existing = groups.get(session.classId);
    if (existing) {
      existing.sessions.push(session);
    } else {
      groups.set(session.classId, {
        classId: session.classId,
        classTitle: session.classTitle,
        teacherName: session.teacher?.displayName ? `Teacher: ${session.teacher.displayName}` : 'Teacher',
        sessions: [session]
      });
    }
  }
  return [...groups.values()];
}

function SessionCard({
  session, mode, rsvpBusy, onRsvp, onEdit, onCancel, attendeesOpen, attendeeState, onToggleAttendees
}: {
  session: ExtraHelpSession;
  mode: 'student' | 'teacher';
  rsvpBusy?: boolean;
  onRsvp?: (attending: boolean) => void;
  onEdit?: () => void;
  onCancel?: () => void;
  attendeesOpen?: boolean;
  attendeeState?: {
    loading: boolean;
    error: string;
    data: { items: Attendee[]; count: number } | null;
  } | null;
  onToggleAttendees?: () => void;
}) {
  const cancelled = session.status === 'cancelled';
  const started = hasStarted(session);
  return (
    <article
      className={`community-card extra-help-session ${cancelled ? 'is-cancelled' : ''}`}
      aria-labelledby={`extra-help-session-${session.id}`}
    >
      <div className="extra-help-session-top">
        <div>
          <div className="extra-help-session-flags">
            <span className={`community-badge ${cancelled ? 'is-cancelled' : ''}`}>
              {cancelled ? 'Cancelled' : 'Scheduled'}
            </span>
            {session.myRsvp && !cancelled ? <span className="community-badge">You plan to attend</span> : null}
            {typeof session.attendeeCount === 'number' && mode === 'teacher' && !cancelled ? (
              <span className="community-badge">
                {session.attendeeCount} {session.attendeeCount === 1 ? 'student plans' : 'students plan'} to attend
              </span>
            ) : null}
          </div>
          <h3 id={`extra-help-session-${session.id}`}>{session.title}</h3>
          <p className="community-muted extra-help-session-class">
            {session.classTitle} · {session.teacher?.displayName || 'Teacher'}
          </p>
        </div>
        {mode === 'teacher' && !cancelled ? (
          <div className="community-actions extra-help-session-actions">
            <button type="button" className="secondary" aria-label={`Edit ${session.title}`} onClick={onEdit}>
              <Pencil size={15} /> Edit session
            </button>
            <button type="button" className="quiet danger" aria-label={`Cancel ${session.title}`} onClick={onCancel}>
              Cancel session
            </button>
          </div>
        ) : null}
      </div>

      <dl className="extra-help-when">
        <div><dt><CalendarClock size={15} /> Date</dt><dd>{dateLabel(session.date)}</dd></div>
        <div><dt><Clock size={15} /> Time</dt><dd>{timeLabel(session.startTime, session.endTime)}</dd></div>
        <div className="extra-help-timezone-cell"><dt>Time zone</dt><dd>{session.timeZone === 'America/New_York' ? 'Eastern (America/New_York)' : session.timeZone || 'Not stated'}</dd></div>
        {session.location ? <div><dt><MapPin size={15} /> Location</dt><dd>{session.location}</dd></div> : null}
      </dl>

      {session.note ? <p className="extra-help-session-note">{session.note}</p> : null}

      {cancelled ? (
        <p className="extra-help-cancelled-copy">
          The teacher cancelled this session. RSVP is closed; this cancellation is not an attendance record.
        </p>
      ) : mode === 'student' ? (
        <div className="extra-help-rsvp">
          <p className="community-muted">
            {session.myRsvp
              ? 'You plan to attend. This is not attendance, a grade or a reserved place.'
              : 'RSVP tells the teacher you plan to attend. It does not mark you present or reserve a place.'}
          </p>
          {started ? (
            <p className="community-muted">RSVP changes are closed because this session has started.</p>
          ) : (
            <button
              type="button"
              className={session.myRsvp ? 'secondary' : 'primary'}
              aria-label={`${session.myRsvp ? 'Cancel RSVP for' : 'RSVP to attend'} ${session.title}`}
              disabled={rsvpBusy}
              onClick={() => onRsvp?.(!session.myRsvp)}
            >
              {rsvpBusy ? 'Saving…' : session.myRsvp ? 'Cancel RSVP' : 'RSVP to attend'}
            </button>
          )}
        </div>
      ) : (
        <div className="extra-help-attendees">
          <div className="community-actions">
            <button
              type="button"
              className="secondary"
              aria-label={`${attendeesOpen ? 'Hide' : 'View'} RSVP list for ${session.title}`}
              aria-expanded={Boolean(attendeesOpen)}
              onClick={onToggleAttendees}
            >
              <Users size={16} /> {attendeesOpen ? 'Hide RSVP list' : `View RSVP list${typeof session.attendeeCount === 'number' ? ` (${session.attendeeCount})` : ''}`}
            </button>
          </div>
          {attendeesOpen ? (
            <div className="extra-help-attendee-panel" role="region" aria-label={`RSVP list for ${session.title}`}>
              <p className="community-muted">Planning to attend — RSVP is not attendance.</p>
              {attendeeState?.loading ? <p role="status">Loading RSVP list…</p> : null}
              {attendeeState?.error ? <p className="community-error" role="alert">{attendeeState.error}</p> : null}
              {attendeeState?.data ? (
                <>
                  <p>
                    <strong>{attendeeState.data.count}</strong>{' '}
                    {attendeeState.data.count === 1 ? 'student plans' : 'students plan'} to attend.
                  </p>
                  {attendeeState.data.items.length === 0 ? (
                    <p className="community-muted">No students have RSVP’d yet.</p>
                  ) : (
                    <ul className="extra-help-attendee-list">
                      {attendeeState.data.items.map((attendee) => (
                        <li key={attendee.id}>{attendee.displayName}</li>
                      ))}
                    </ul>
                  )}
                  <p className="community-muted">
                    Names are shown only to the verified owner teacher. No contact details, grades or schedules are included.
                  </p>
                </>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </article>
  );
}
