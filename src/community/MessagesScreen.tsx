import {useEffect, useRef, useState, type FormEvent} from 'react';
import {Search, Send, Swords, ShieldAlert, ChevronLeft, Flag} from 'lucide-react';
import {api} from './api';
import type {ScreenProps, PeerSummary, ChatMessage} from './types';
import {errorText} from './types';

/**
 * Approved messages screen (design 08): inbox of mutually accepted friends and
 * a focused conversation, side by side on desktop. Sending uses the real
 * message API; there are no typing, online or delivery signals beyond what the
 * server actually stores. Drafts are per-thread and kept only in memory.
 */
export function MessagesScreen({user, onNavigate, focus}: ScreenProps) {
  const [friends, setFriends] = useState<PeerSummary[] | null>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState<string | null>(focus?.peerId ?? null);
  const [thread, setThread] = useState<ChatMessage[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [revoked, setRevoked] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const log = useRef<HTMLOListElement>(null);
  async function loadFriends() {
    try { setFriends((await api<{items: PeerSummary[]}>('/peers')).items); } catch (e) { setError(errorText(e, 'Could not load your friends.')); setFriends([]); }
  }
  useEffect(() => { void loadFriends(); }, []);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    setThread([]); setRevoked(false); setNotice(''); setError('');
    api<{items: ChatMessage[]}>(`/messages/${active}?limit=50`).then(async (r) => {
      if (!alive) return;
      setThread(r.items);
      if (r.items.some((m) => !m.fromMe && !m.readAt)) { await api(`/messages/${active}/read`, {}).catch(() => {}); void loadFriends(); }
    }).catch((e) => { if (alive) { setRevoked(true); setError(errorText(e, 'This conversation is not available.')); } });
    return () => { alive = false; };
  }, [active]);
  useEffect(() => { log.current?.lastElementChild?.scrollIntoView?.({block: 'end'}); }, [thread]);

  const peer = friends?.find((f) => f.id === active) ?? null;
  const draft = active ? drafts[active] ?? '' : '';
  const shown = (friends ?? []).filter((f) => f.displayName.toLowerCase().includes(query.trim().toLowerCase()));

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!active || !draft.trim() || busy) return;
    setBusy(true); setError('');
    try {
      const r = await api<{item: ChatMessage}>(`/messages/${active}`, {body: draft.trim()});
      setThread((t) => [...t, r.item]);
      setDrafts((d) => ({...d, [active]: ''}));
    } catch (err) { setError(`Not sent. ${errorText(err, 'Try again.')}`); } finally { setBusy(false); }
  }
  async function block() {
    if (!active || !peer || !window.confirm(`Block ${peer.displayName}? This removes the friendship and stops messages.`)) return;
    try { await api('/blocks', {peerId: active}); setNotice(`${peer.displayName} is blocked.`); setActive(null); await loadFriends(); } catch (err) { setError(errorText(err, 'Could not block.')); }
  }
  async function report(message: ChatMessage) {
    try { await api('/reports', {kind: 'message', sourceId: message.id, reason: 'unsafe', details: ''}); setNotice('Reported. A staff member reviews only that one message.'); } catch (err) { setError(errorText(err, 'Could not report.')); }
  }

  if (user.role !== 'student') return <section className="msgs"><h1>Messages</h1><p>Messages are only between students who are friends.</p></section>;

  return (
    <section className={`msgs ${active ? 'has-thread' : ''}`} aria-labelledby="msgs-title">
      <div className="msgs-inbox">
        <p className="today-crumb">Messages</p>
        <h1 id="msgs-title">Messages</h1>
        <p className="community-muted">Only with friends you’ve both accepted.</p>
        <label className="library-search"><Search size={16} aria-hidden="true" /><input type="search" aria-label="Search conversations" placeholder="Search friends" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
        {notice && <p role="status">{notice}</p>}
        {!friends ? <p role="status">Loading…</p> : friends.length === 0 ? <div className="today-empty"><p>No friends yet. Add a friend by their exact username to start talking.</p><button className="secondary" onClick={() => onNavigate('peers')}>Find friends</button></div> : (
          <ul className="library-list" aria-label="Conversations">
            {shown.map((f) => <li key={f.id}><button className="library-item msgs-row" aria-current={active === f.id ? 'true' : undefined} onClick={() => setActive(f.id)}>
              <span className="today-vs"><span>{f.displayName.slice(0, 1)}</span></span>
              <span><strong>{f.displayName}</strong><small>{f.unreadCount ? `${f.unreadCount} new message${f.unreadCount === 1 ? '' : 's'}` : 'Friend'}</small></span>
            </button></li>)}
            {shown.length === 0 && <li className="community-muted">No friend matches that search.</li>}
          </ul>
        )}
      </div>
      <div className="msgs-thread" aria-live="polite">
        {!active ? <p className="community-muted msgs-empty">Choose a friend to see your conversation.</p> : <>
          <header className="msgs-thread-head">
            <button className="quiet msgs-back" onClick={() => setActive(null)}><ChevronLeft size={18} aria-hidden="true" />Back</button>
            <h2>{peer?.displayName ?? 'Conversation'}</h2>
            {peer && <div className="community-actions"><button className="secondary" onClick={() => onNavigate('challenges')}><Swords size={16} aria-hidden="true" />Challenge</button><button className="quiet" onClick={() => void block()}><ShieldAlert size={16} aria-hidden="true" />Block</button></div>}
          </header>
          {error && <p className="community-error" role="alert">{error}</p>}
          {revoked || !peer ? <p className="community-muted">You can’t message this person. Messaging needs a current accepted friendship.</p> : <>
            <ol className="msgs-log" ref={log}>
              {thread.length === 0 && <li className="community-muted">No messages yet. Say hi.</li>}
              {thread.map((m) => <li key={m.id} className={m.fromMe ? 'me' : 'them'}>
                <p className="msgs-bubble">{m.body}</p>
                <small>{new Date(m.createdAt).toLocaleString(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})}{!m.fromMe && <button className="quiet msgs-report" aria-label="Report this message" onClick={() => void report(m)}><Flag size={12} aria-hidden="true" /></button>}</small>
              </li>)}
            </ol>
            <form className="msgs-compose" onSubmit={send}>
              <label htmlFor="msgs-draft" className="sr-only">Write a message</label>
              <textarea id="msgs-draft" rows={2} maxLength={2000} value={draft} onChange={(e) => setDrafts((d) => ({...d, [active]: e.target.value}))} placeholder={`Message ${peer.displayName}`} />
              <button className="primary" disabled={busy || !draft.trim()} aria-label="Send message"><Send size={16} aria-hidden="true" /></button>
            </form>
            <p className="community-muted msgs-note">Teachers and parents can’t read your messages. A report shares only the reported message with staff.</p>
          </>}
        </>}
      </div>
    </section>
  );
}
