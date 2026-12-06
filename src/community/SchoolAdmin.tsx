import {useEffect, useState, type FormEvent} from 'react';
import {ArrowRight} from 'lucide-react';
import {api} from './api';
import {useBrand} from '../brand/brand';
import {SchoolPanel} from './SchoolPanel';
import type {ScreenProps} from './types';
import {errorText} from './types';

type Policies = Record<'peerMessaging' | 'headToHead' | 'setSharing', boolean>;
interface Overview {totals: {classes: number; students: number; teachers: number; assignments: number; publishedSets: number}; campuses: {id: string; name: string; classes: number; students: number}[]; teachers: {id: string; displayName: string; classes: number; publishedSets: number; assignments: number}[]; notice: string}
interface Announcement {id: string; title: string; body: string; audience: string; campus: string; createdAt: string; removedAt: string | null; author: {displayName: string} | null}
interface HistoryItem {id: string; action: string; createdAt: string; actor: {displayName: string} | null; target: {displayName: string; role: string} | null; detail: {changes?: {label: string; from: boolean; to: boolean}[]; reason?: string; title?: string; verified?: boolean; audience?: string} | null}
type Section = 'overview' | 'people' | 'classes' | 'materials' | 'schedule' | 'community' | 'announcements' | 'settings' | 'history';

const SECTIONS: {key: Section; label: string; note: string}[] = [
  {key: 'people', label: 'People & permissions', note: 'Approve staff accounts and review who has access.'},
  {key: 'classes', label: 'Classes & assignments', note: 'Sections and the work shared with each class.'},
  {key: 'materials', label: 'Learning materials', note: 'What is published across the school — not students’ private notes.'},
  {key: 'schedule', label: 'Schedule & calendar', note: 'What powers the student school day, and what isn’t connected yet.'},
  {key: 'community', label: 'Community & reports', note: 'Community features and reported evidence.'},
  {key: 'announcements', label: 'Announcements', note: 'Choose the audience and publish a school notice.'},
  {key: 'settings', label: 'App settings', note: 'School-wide feature policies, with a reviewed draft.'},
  {key: 'history', label: 'Change history', note: 'Recorded administrative changes.'}
];

function describe(e: HistoryItem) {
  if (e.action === 'policy_change') return `Changed ${e.detail?.changes?.map((c) => `${c.label} ${c.to ? 'on' : 'off'}`).join(', ')}${e.detail?.reason ? ` — “${e.detail.reason}”` : ''}`;
  if (e.action === 'announcement_publish') return `Published announcement “${e.detail?.title}” to ${e.detail?.audience}`;
  if (e.action === 'announcement_remove') return `Removed announcement “${e.detail?.title}”`;
  if (e.action === 'admin_verify') return `${e.detail?.verified ? 'Approved' : 'Removed approval for'} ${e.target?.displayName ?? 'an account'}${e.target ? ` (${e.target.role})` : ''}`;
  return e.action;
}

/**
 * Approved full school administration workspace (design 15 v2). Every section
 * is backed by a real route: overview counts, account approvals, feature
 * policies (enforced on the server), announcements and change history.
 * Sections without a backend say so instead of showing controls.
 */
export function SchoolAdmin({user, onNavigate, focus}: ScreenProps) {
  const brand = useBrand();
  const [section, setSection] = useState<Section>((focus?.section as Section) || 'overview');
  const [overview, setOverview] = useState<Overview | null>(null);
  const [baseline, setBaseline] = useState<Policies | null>(null), [draft, setDraft] = useState<Policies | null>(null), [labels, setLabels] = useState<Record<string, string>>({});
  const [reviewing, setReviewing] = useState(false), [reason, setReason] = useState('');
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [form, setForm] = useState({title: '', body: '', audience: 'everyone', campus: 'all'});
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false);
  async function load() {
    try {
      const [o, p, a, h] = await Promise.all([api<Overview>('/admin/overview'), api<{item: Policies; labels: Record<string, string>}>('/admin/policies'), api<{items: Announcement[]}>('/admin/announcements'), api<{items: HistoryItem[]}>('/admin/history')]);
      if (o?.totals) setOverview(o);
      if (p?.item) { setBaseline(p.item); setDraft(p.item); setLabels(p.labels ?? {}); }
      setAnnouncements(Array.isArray(a?.items) ? a.items : []); setHistory(Array.isArray(h?.items) ? h.items : []);
    } catch (e) { setError(errorText(e, 'Could not load the administration workspace.')); }
  }
  useEffect(() => { if (user.role === 'admin' && user.verified) void load(); }, [user.id]);

  if (user.role !== 'admin' || !user.verified) return <section className="admin"><h1>School administration</h1><div className="today-empty" role="status"><p>This workspace needs an approved school administrator account. No school data is shown.</p></div></section>;
  const diff = baseline && draft ? (Object.keys(draft) as (keyof Policies)[]).filter((k) => draft[k] !== baseline[k]) : [];
  function go(s: Section) { setSection(s); setNotice(''); setError(''); setReviewing(false); }

  async function applyPolicies() {
    setBusy(true); setError('');
    try {
      const body: Record<string, unknown> = Object.fromEntries(diff.map((k) => [k, draft![k]]));
      if (reason.trim()) body.reason = reason.trim();
      await api('/admin/policies', body, 'PUT');
      setNotice('Settings applied and recorded in change history.'); setReviewing(false); setReason(''); await load();
    } catch (e) { setError(errorText(e, 'Settings were not applied.')); } finally { setBusy(false); }
  }
  async function publish(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try { await api('/admin/announcements', form); setForm({title: '', body: '', audience: 'everyone', campus: 'all'}); setNotice('Announcement published.'); await load(); }
    catch (err) { setError(errorText(err, 'Announcement was not published.')); } finally { setBusy(false); }
  }
  async function removeAnnouncement(id: string) {
    if (!window.confirm('Remove this announcement for everyone?')) return;
    try { await api(`/admin/announcements/${id}`, undefined, 'DELETE'); setNotice('Announcement removed.'); await load(); } catch (err) { setError(errorText(err, 'Could not remove it.')); }
  }

  return <section className="admin" aria-labelledby="admin-title">
    <p className="today-crumb">{brand.schoolName ?? brand.productName} / Administration</p>
    <span className="today-status">SCHOOL ADMINISTRATOR</span>
    <h1 id="admin-title">Manage the {brand.schoolName ?? brand.productName} community.</h1>
    <p className="community-muted">People, classes, learning and community settings—all in one place.</p>
    <nav className="admin-tabs" aria-label="Administration sections">
      <button className="library-chip" aria-pressed={section === 'overview'} onClick={() => go('overview')}>Overview</button>
      {SECTIONS.map((s) => <button key={s.key} className="library-chip" aria-pressed={section === s.key} onClick={() => go(s.key)}>{s.label}</button>)}
    </nav>
    {error && <p className="community-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}

    {section === 'overview' && <div className="today-grid">
      <div className="today-main">
        {overview && <div className="admin-stats">{([['Classes', overview.totals.classes], ['Students in classes', overview.totals.students], ['Approved teachers', overview.totals.teachers], ['Assignments', overview.totals.assignments], ['Published sets', overview.totals.publishedSets]] as [string, number][]).map(([l, n]) => <div key={l}><strong>{n}</strong><small>{l}</small></div>)}</div>}
        {overview && <p className="today-footnote">{overview.notice}</p>}
        <h2 className="today-section-title">School controls</h2>
        <ul className="admin-entries">{SECTIONS.map((s) => <li key={s.key}><button onClick={() => go(s.key)}><span><strong>{s.label}</strong><small>{s.note}</small></span><ArrowRight size={18} aria-hidden="true" /></button></li>)}</ul>
      </div>
      <aside className="today-side"><PolicyCard /></aside>
    </div>}

    {section === 'people' && <SchoolPanel user={user} />}

    {section === 'classes' && overview && <div className="admin-panel">
      <h2>Classes & assignments</h2>
      <table className="admin-table"><thead><tr><th scope="col">Campus</th><th scope="col">Classes</th><th scope="col">Students</th></tr></thead><tbody>{overview.campuses.map((c) => <tr key={c.id}><td>{brand.campuses[c.id] ?? c.name}</td><td>{c.classes}</td><td>{c.students}</td></tr>)}</tbody></table>
      <table className="admin-table"><thead><tr><th scope="col">Teacher</th><th scope="col">Classes</th><th scope="col">Assignments</th><th scope="col">Published sets</th></tr></thead><tbody>{overview.teachers.map((t) => <tr key={t.id}><td>{t.displayName}</td><td>{t.classes}</td><td>{t.assignments}</td><td>{t.publishedSets}</td></tr>)}</tbody></table>
      <p className="today-footnote">Activity counts only — not teaching quality, attendance or grades. Teachers manage their own sections; class-level progress is under Class progress.</p>
      <button className="secondary" onClick={() => onNavigate('progress')}>Open class progress</button>
    </div>}

    {section === 'materials' && overview && <div className="admin-panel"><h2>Learning materials</h2><p><strong>{overview.totals.publishedSets}</strong> teacher-published class sets across the school. Students’ private sets and notes are never listed here.</p><p className="community-muted">Reported material is reviewed in Reports & support.</p><button className="secondary" onClick={() => onNavigate('moderation')}>Open reports & support</button></div>}

    {section === 'schedule' && <div className="admin-panel"><h2>Schedule & calendar</h2><p>Today, the student day is built only from meeting times each teacher sets on their own sections, in the section’s time zone, with per-class date exceptions.</p><p><strong>Not available yet:</strong> a school-wide bell schedule, letter-day rotation and calendar administration. Until a school-confirmed calendar is connected, students never see an inferred letter day or invented times.</p></div>}

    {section === 'community' && <div className="admin-panel"><h2>Community & reports</h2><PolicyCard compact /><p className="community-muted">Reports show only the reported item as evidence — never whole private conversations.</p><button className="secondary" onClick={() => onNavigate('moderation')}>Review reports</button></div>}

    {section === 'announcements' && <div className="admin-panel">
      <h2>Announcements</h2>
      <form className="community-card admin-form" onSubmit={publish} aria-label="New announcement">
        <label htmlFor="ann-title">Title</label><input id="ann-title" required maxLength={120} value={form.title} onChange={(e) => setForm({...form, title: e.target.value})} />
        <label htmlFor="ann-body">Message</label><textarea id="ann-body" required maxLength={2000} rows={3} value={form.body} onChange={(e) => setForm({...form, body: e.target.value})} />
        <div className="community-grid"><div><label htmlFor="ann-aud">Audience</label><select id="ann-aud" value={form.audience} onChange={(e) => setForm({...form, audience: e.target.value})}><option value="everyone">Everyone</option><option value="students">Students</option><option value="teachers">Teachers</option><option value="parents">Parents</option></select></div>
          <div><label htmlFor="ann-campus">Campus</label><select id="ann-campus" value={form.campus} onChange={(e) => setForm({...form, campus: e.target.value})}><option value="all">All campuses</option>{Object.entries(brand.campuses).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></div></div>
        <p className="community-muted">Preview: “{form.title || 'Title'}” — shown to {form.audience === 'everyone' ? 'everyone' : form.audience} {form.campus === 'all' ? 'on all campuses' : `at ${brand.campuses[form.campus] ?? form.campus}`}. In-app only; no email or push is sent.</p>
        <button className="primary" disabled={busy}>Publish announcement</button>
      </form>
      <ul className="room-posts">{announcements.map((a) => <li key={a.id} className={`room-post announcement ${a.removedAt ? 'is-removed' : ''}`}><p className="today-post-meta"><strong>{a.title}</strong> · {a.audience} · {a.campus === 'all' ? 'all campuses' : brand.campuses[a.campus] ?? a.campus} · {new Date(a.createdAt).toLocaleDateString()}{a.removedAt ? ' · removed' : ''}</p><p>{a.body}</p>{!a.removedAt && <button className="quiet" onClick={() => void removeAnnouncement(a.id)}>Remove</button>}</li>)}</ul>
    </div>}

    {section === 'settings' && baseline && draft && <div className="admin-panel">
      <h2>App settings</h2>
      <p className="community-muted">Changes stay a draft until you review and apply them. Turning a feature off is enforced by the server for everyone at this school.</p>
      <ul className="admin-switches">{(Object.keys(draft) as (keyof Policies)[]).map((k) => <li key={k}><span><strong>{labels[k] ?? k}</strong><small>{baseline[k] ? 'Currently on' : 'Currently off'}</small></span>
        <button role="switch" aria-checked={draft[k]} aria-label={labels[k] ?? k} className={`admin-switch ${draft[k] ? 'on' : ''}`} onClick={() => { setDraft({...draft, [k]: !draft[k]}); setReviewing(false); }}><span /></button></li>)}</ul>
      {!reviewing ? <div className="community-actions"><button className="primary" disabled={!diff.length} onClick={() => setReviewing(true)}>Review changes</button><button className="quiet" disabled={!diff.length} onClick={() => setDraft(baseline)}>Reset draft</button></div> : <div className="community-card" aria-label="Review changes">
        <h3>Review changes</h3>
        <table className="admin-table"><thead><tr><th scope="col">Setting</th><th scope="col">Now</th><th scope="col">After</th></tr></thead><tbody>{diff.map((k) => <tr key={k}><td>{labels[k]}</td><td>{baseline[k] ? 'On' : 'Off'}</td><td><strong>{draft[k] ? 'On' : 'Off'}</strong></td></tr>)}</tbody></table>
        <label htmlFor="policy-reason">Reason (recorded in change history)</label><input id="policy-reason" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        <div className="community-actions"><button className="primary" disabled={busy} onClick={() => void applyPolicies()}>{busy ? 'Applying…' : 'Apply changes'}</button><button className="secondary" onClick={() => setReviewing(false)}>Keep editing</button></div>
      </div>}
      {!diff.length && <p className="community-muted">No changes to the current settings.</p>}
    </div>}

    {section === 'history' && <div className="admin-panel"><h2>Change history</h2>{history.length === 0 ? <p className="community-muted">No administrative changes recorded yet.</p> : <ol className="admin-history">{history.map((e) => <li key={e.id}><strong>{describe(e)}</strong><small>{e.actor?.displayName ?? 'Operator'} · {new Date(e.createdAt).toLocaleString()}</small></li>)}</ol>}<p className="today-footnote">Administrative changes only. Sign-in and security events are not listed here.</p></div>}
  </section>;

  function PolicyCard({compact = false}: {compact?: boolean}) {
    if (!baseline) return null;
    return <div className={`admin-policy ${compact ? 'compact' : ''}`}><h2>Community controls</h2>{(Object.keys(baseline) as (keyof Policies)[]).map((k) => <p key={k}><span>{labels[k] ?? k}</span><strong>{baseline[k] ? 'On' : 'Off'}</strong></p>)}<button className="secondary" onClick={() => go('settings')}>Change settings</button></div>;
  }
}
