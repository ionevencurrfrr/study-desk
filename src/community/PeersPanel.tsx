import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from './api';
import type { Viewer } from './api';
import './peers.css';

interface PeerSummary {
  id: string;
  displayName: string;
  since?: string;
  unreadCount?: number;
}

interface PeerRequest {
  id: string;
  status: 'pending';
  direction: 'incoming' | 'outgoing';
  createdAt: string;
  peer: { id: string; displayName: string };
}

type Relationship = 'none' | 'outgoing' | 'incoming' | 'accepted' | 'declined';

interface FriendLookup extends PeerSummary {
  relationship: Relationship;
  requestId: string | null;
}

type SearchState = 'idle' | 'searching' | 'found' | 'none';

interface BlockedPeer {
  id: string;
  peer: { id: string; displayName: string };
  createdAt: string;
}

interface ChatMessage {
  id: string;
  fromMe: boolean;
  body: string;
  createdAt: string;
  readAt: string | null;
}

interface ThreadResponse {
  items: ChatMessage[];
  nextCursor: string | null;
  peer: { id: string; displayName: string };
}

interface ClassChoice {
  id: string;
  title: string;
  subject?: string;
  period?: string;
}

interface BoardEntry {
  rank: number;
  userId: string;
  displayName: string;
  points: number;
  practiceCount: number;
  isMe: boolean;
}

interface BoardResponse {
  items: BoardEntry[];
  class: { id: string; title: string };
  period: { days: number; from: string; to: string };
  me: { rank: number | null; points: number; practiceCount: number; optedIn: boolean };
  notice: string;
}

const REASONS = [
  ['harassment', 'Harassment or bullying'],
  ['spam', 'Spam or unwanted messages'],
  ['unsafe', 'Unsafe content'],
  ['other', 'Something else']
] as const;

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : 'That action could not be completed. Please try again.';
}

function formatTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
}

function relationshipLabel(relationship: Relationship) {
  switch (relationship) {
    case 'outgoing': return 'Request pending';
    case 'incoming': return 'Needs your answer';
    case 'accepted': return 'Friends';
    case 'declined': return 'Declined';
    default: return 'Not connected';
  }
}

function relationshipCopy(item: FriendLookup) {
  switch (item.relationship) {
    case 'outgoing':
      return 'Friend request pending. You can chat after they accept.';
    case 'incoming':
      return `${item.displayName} sent you a friend request.`;
    case 'accepted':
      return "You're friends. Your conversation is private.";
    case 'declined':
      return 'Your earlier request was declined. Sending another is unavailable for now.';
    default:
      return 'Not connected yet.';
  }
}

export function PeersPanel({ user }: { user: Viewer }) {
  const canUse = user.role === 'student' && user.verified;
  const [booting, setBooting] = useState(true);
  const [peers, setPeers] = useState<PeerSummary[]>([]);
  const [requests, setRequests] = useState<PeerRequest[]>([]);
  const [blocks, setBlocks] = useState<BlockedPeer[]>([]);
  const [classes, setClasses] = useState<ClassChoice[]>([]);
  const [classId, setClassId] = useState('');
  const [board, setBoard] = useState<BoardResponse | null>(null);
  const [boardLoading, setBoardLoading] = useState(false);
  const [optedIn, setOptedIn] = useState(Boolean(user.leaderboardOptIn));

  const [query, setQuery] = useState('');
  const [searchUsername, setSearchUsername] = useState('');
  const [searchResult, setSearchResult] = useState<FriendLookup | null>(null);
  const [searchState, setSearchState] = useState<SearchState>('idle');
  const searchSeq = useRef(0);
  const threadSeq = useRef(0);

  const [selected, setSelected] = useState<PeerSummary | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [threadLoading, setThreadLoading] = useState(false);
  const [draft, setDraft] = useState('');
  const [reportingId, setReportingId] = useState<string | null>(null);
  const [reportReason, setReportReason] = useState('harassment');
  const [reportDetails, setReportDetails] = useState('');
  const [blockingId, setBlockingId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  const loadBoard = useCallback(async (targetClassId: string) => {
    if (!targetClassId) {
      setBoard(null);
      return;
    }
    setBoardLoading(true);
    setBoard(null);
    try {
      const data = await api<BoardResponse>(`/leaderboard?classId=${encodeURIComponent(targetClassId)}&days=7`);
      setBoard(data);
      setOptedIn(Boolean(data.me?.optedIn));
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBoardLoading(false);
    }
  }, []);

  // Account changes must not briefly show the previous student's friends,
  // requests, conversation or an in-flight lookup result.
  useEffect(() => {
    searchSeq.current += 1;
    threadSeq.current += 1;
    setQuery('');
    setSearchUsername('');
    setSearchResult(null);
    setSearchState('idle');
    setPeers([]);
    setRequests([]);
    setBlocks([]);
    setClasses([]);
    setClassId('');
    setBoard(null);
    setSelected(null);
    setMessages([]);
    setNextCursor(null);
    setDraft('');
    setReportingId(null);
    setBlockingId(null);
    setRemovingId(null);
    setOptedIn(Boolean(user.leaderboardOptIn));
    setBusy(null);
    setThreadLoading(false);
    setBoardLoading(false);
    setError('');
    setStatus('');
  }, [user.id]);

  useEffect(() => {
    if (!canUse) {
      setBooting(false);
      return undefined;
    }
    let cancelled = false;
    setBooting(true);
    (async () => {
      try {
        const [peerData, requestData, blockData, classData] = await Promise.all([
          api<{ items: PeerSummary[] }>('/peers'),
          api<{ items: PeerRequest[] }>('/peers/requests'),
          api<{ items: BlockedPeer[] }>('/blocks'),
          api<{ items: ClassChoice[] }>('/leaderboard/classes')
        ]);
        if (cancelled) return;
        setPeers(peerData.items);
        setRequests(requestData.items);
        setBlocks(blockData.items);
        setClasses(classData.items);
        setClassId((current) => current || classData.items[0]?.id || '');
      } catch (caught) {
        if (!cancelled) setError(messageOf(caught));
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => { cancelled = true; };
  }, [canUse, user.id]);

  useEffect(() => {
    if (classId) void loadBoard(classId);
  }, [classId, loadBoard]);

  function changeQuery(value: string) {
    setQuery(value);
    // Invalidate any in-flight lookup before its response can repopulate the
    // preview for something the student is no longer searching for.
    searchSeq.current += 1;
    setSearchResult(null);
    setSearchState('idle');
    setSearchUsername('');
    if (busy === 'lookup') setBusy(null);
  }

  async function findFriend(event: FormEvent) {
    event.preventDefault();
    const username = query.trim();
    if (!username) return;
    const sequence = ++searchSeq.current;
    setBusy('lookup');
    setError('');
    setStatus('');
    setSearchResult(null);
    setSearchUsername('');
    setSearchState('searching');
    try {
      const data = await api<{ item: FriendLookup | null }>(
        `/peers/lookup?username=${encodeURIComponent(username)}`
      );
      if (sequence !== searchSeq.current) return;
      setSearchUsername(username);
      if (data.item) {
        setSearchResult(data.item);
        setSearchState('found');
      } else {
        setSearchState('none');
      }
    } catch (caught) {
      if (sequence === searchSeq.current) {
        setSearchState('idle');
        setError(messageOf(caught));
      }
    } finally {
      if (sequence === searchSeq.current) setBusy(null);
    }
  }

  async function sendFriendRequest() {
    if (!searchResult || !searchUsername) return;
    setBusy('request');
    setError('');
    setStatus('');
    try {
      const result = await api<{
        item: {
          id: string;
          status: 'pending';
          direction: 'outgoing';
          createdAt: string;
          peer: { id: string; displayName: string };
        };
      }>('/peers/invites', { username: searchUsername });
      setRequests((current) => [
        {
          id: result.item.id,
          status: 'pending',
          direction: 'outgoing',
          createdAt: result.item.createdAt,
          peer: result.item.peer
        },
        ...current.filter((request) => request.id !== result.item.id)
      ]);
      setSearchResult((current) => (
        current && current.id === result.item.peer.id
          ? { ...current, relationship: 'outgoing', requestId: result.item.id }
          : current
      ));
      setStatus(`Friend request sent to ${result.item.peer.displayName}.`);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  }

  async function acceptFriendRequest(requestId: string, peer: { id: string; displayName: string }) {
    setBusy(`accept-${requestId}`);
    setError('');
    setStatus('');
    try {
      const result = await api<{ item: PeerSummary }>(`/peers/requests/${requestId}/accept`, {});
      setRequests((current) => current.filter((row) => row.id !== requestId));
      setPeers((current) => {
        if (current.some((row) => row.id === result.item.id)) return current;
        return [...current, { ...result.item, unreadCount: 0 }]
          .sort((left, right) => left.displayName.localeCompare(right.displayName));
      });
      setSearchResult((current) => (
        current && current.id === peer.id
          ? { ...current, relationship: 'accepted', requestId: null }
          : current
      ));
      setStatus(`You are now connected with ${result.item.displayName}. You can message when you are ready.`);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  }

  async function declineFriendRequest(requestId: string, peer: { id: string; displayName: string }) {
    setBusy(`decline-${requestId}`);
    setError('');
    setStatus('');
    try {
      await api(`/peers/requests/${requestId}/decline`, {});
      setRequests((current) => current.filter((row) => row.id !== requestId));
      setSearchResult((current) => (
        current && current.id === peer.id
          ? { ...current, relationship: 'none', requestId: null }
          : current
      ));
      setStatus('Friend request declined. Nothing is shared with them.');
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  }

  async function cancelFriendRequest(requestId: string) {
    setBusy(`cancel-${requestId}`);
    setError('');
    setStatus('');
    try {
      await api(`/peers/requests/${requestId}`, undefined, 'DELETE');
      setRequests((current) => current.filter((row) => row.id !== requestId));
      setSearchResult((current) => (
        current && current.requestId === requestId
          ? { ...current, relationship: 'none', requestId: null }
          : current
      ));
      setStatus('Friend request cancelled.');
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  }

  async function openPeer(peer: PeerSummary) {
    const sequence = ++threadSeq.current;
    setSelected(peer);
    setMessages([]);
    setNextCursor(null);
    setReportingId(null);
    setBlockingId(null);
    setRemovingId(null);
    setError('');
    setStatus('');
    setThreadLoading(true);
    try {
      const data = await api<ThreadResponse>(`/messages/${peer.id}`);
      if (sequence !== threadSeq.current) return;
      setMessages(data.items);
      setNextCursor(data.nextCursor);
      setPeers((current) => current.map((row) => (
        row.id === peer.id ? { ...row, unreadCount: 0 } : row
      )));
      if (data.items.some((message) => !message.fromMe && !message.readAt)) {
        try {
          await api(`/messages/${peer.id}/read`, {});
        } catch {
          // Reading the thread still succeeded; an unread badge is not worth an error.
        }
      }
    } catch (caught) {
      if (sequence === threadSeq.current) {
        setError(messageOf(caught));
        setSelected(null);
        setMessages([]);
        setNextCursor(null);
      }
    } finally {
      if (sequence === threadSeq.current) setThreadLoading(false);
    }
  }

  async function loadOlder() {
    if (!selected || !nextCursor) return;
    setBusy('older');
    setError('');
    try {
      const data = await api<ThreadResponse>(
        `/messages/${selected.id}?limit=30&cursor=${encodeURIComponent(nextCursor)}`
      );
      setMessages((current) => [...data.items, ...current]);
      setNextCursor(data.nextCursor);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  }

  async function sendMessage(event: FormEvent) {
    event.preventDefault();
    if (!selected) return;
    const body = draft.trim();
    if (!body) return;
    setBusy('send');
    setError('');
    setStatus('');
    try {
      const result = await api<{ item: ChatMessage }>(`/messages/${selected.id}`, { body });
      setMessages((current) => [...current, result.item]);
      setDraft('');
      setStatus('Message sent.');
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  }

  async function removeFriend(peer: PeerSummary) {
    setBusy('unfriend');
    setError('');
    setStatus('');
    try {
      await api(`/peers/connections/${peer.id}`, undefined, 'DELETE');
      setPeers((current) => current.filter((row) => row.id !== peer.id));
      setSearchResult((current) => (
        current && current.id === peer.id
          ? { ...current, relationship: 'none', requestId: null }
          : current
      ));
      if (selected?.id === peer.id) {
        threadSeq.current += 1;
        setSelected(null);
        setMessages([]);
        setNextCursor(null);
      }
      setRemovingId(null);
      setStatus(`${peer.displayName} removed from your friends. You can send a new request later.`);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  }

  async function blockPeer(peer: PeerSummary) {
    setBusy('block');
    setError('');
    setStatus('');
    try {
      const result = await api<{ item: BlockedPeer }>('/blocks', { peerId: peer.id });
      setBlocks((current) => [...current, result.item]);
      setPeers((current) => current.filter((row) => row.id !== peer.id));
      setRequests((current) => current.filter((row) => row.peer.id !== peer.id));
      if (searchResult?.id === peer.id) {
        searchSeq.current += 1;
        setSearchResult(null);
        setSearchState('idle');
        setSearchUsername('');
      }
      if (selected?.id === peer.id) {
        threadSeq.current += 1;
        setSelected(null);
        setMessages([]);
        setNextCursor(null);
      }
      setBlockingId(null);
      setRemovingId(null);
      setStatus(`${peer.displayName} is blocked. Messages and invitations are stopped both ways.`);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  }

  async function unblockPeer(blocked: BlockedPeer) {
    setBusy(`unblock-${blocked.id}`);
    setError('');
    setStatus('');
    try {
      await api(`/blocks/${blocked.peer.id}`, undefined, 'DELETE');
      setBlocks((current) => current.filter((row) => row.id !== blocked.id));
      setStatus(`You unblocked ${blocked.peer.displayName}. Messaging stays off until you both reconnect.`);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  }

  async function submitReport(event: FormEvent, messageId: string) {
    event.preventDefault();
    setBusy('report');
    setError('');
    setStatus('');
    try {
      await api('/reports', {
        kind: 'message',
        sourceId: messageId,
        reason: reportReason,
        details: reportDetails.trim()
      });
      setReportingId(null);
      setReportReason('harassment');
      setReportDetails('');
      setStatus('Report sent to staff. They will see only this message and your note.');
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  }

  async function toggleLeaderboard(checked: boolean) {
    const previous = optedIn;
    setOptedIn(checked);
    setBusy('optin');
    setError('');
    setStatus('');
    try {
      const result = await api<{ user: { leaderboardOptIn: boolean } }>(
        '/me', { leaderboardOptIn: checked }, 'PATCH'
      );
      setOptedIn(Boolean(result.user.leaderboardOptIn));
      setStatus(checked
        ? 'You are on your class practice leaderboard. You can leave at any time.'
        : 'You are off the leaderboard. Your practice history stays private.');
      if (classId) await loadBoard(classId);
    } catch (caught) {
      setOptedIn(previous);
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  }

  if (!canUse) {
    return (
      <section className="community-panel" aria-labelledby="peers-heading">
        <h2 id="peers-heading">Friends</h2>
        <p className="community-muted">
          {user.role === 'student'
            ? 'Friend requests unlock after your account and class membership are approved.'
            : 'Friend requests and messaging are for approved students. Teacher and staff tools stay with your class workspace.'}
        </p>
      </section>
    );
  }

  return (
    <section className="community-panel peers-panel" aria-labelledby="peers-heading">
      <h2 id="peers-heading">Friends</h2>
      <p className="community-muted">
        Find a friend by their exact username, send a request, and chat after they accept. There is no public
        student directory, and friends never share live location or schedules here.
      </p>

      {error && <p className="community-error" role="alert">{error}</p>}
      {status && <p className="community-muted" role="status">{status}</p>}
      {booting && <p className="community-muted">Loading your friends…</p>}

      <div className="community-grid">
        <div className="community-card">
          <h3>Find a friend</h3>
          <form onSubmit={findFriend}>
            <label htmlFor="friend-username">Find a friend by exact username</label>
            <input
              id="friend-username"
              name="username"
              value={query}
              onChange={(event) => changeQuery(event.target.value)}
              autoComplete="off"
              maxLength={24}
              required
            />
            <p className="community-muted">
              Exact username only. We don&apos;t show a directory, classes, schedules or locations.
            </p>
            <button type="submit" className="primary" disabled={Boolean(busy) || !query.trim()}>
              Find friend
            </button>
          </form>

          {searchState !== 'idle' && (
            <section className="peers-result" aria-label="Friend search result" aria-live="polite">
              {searchState === 'searching' && (
                <p className="community-muted">Searching by exact username…</p>
              )}
              {searchState === 'none' && (
                <p className="community-muted">
                  No eligible student found for that exact username. Check the spelling, or ask them for their exact
                  username. There is no public directory.
                </p>
              )}
              {searchState === 'found' && searchResult && (
                <>
                  <div className="peers-result-head">
                    <div>
                      <strong>{searchResult.displayName}</strong>
                      <p className="community-muted">
                        Verified student at your school. Only a display name and connection status are shown.
                      </p>
                    </div>
                    <span className="peers-result-status">{relationshipLabel(searchResult.relationship)}</span>
                  </div>
                  <p>{relationshipCopy(searchResult)}</p>
                  <div className="community-actions">
                    {searchResult.relationship === 'none' && (
                      <button
                        type="button"
                        className="primary"
                        onClick={() => { void sendFriendRequest(); }}
                        disabled={Boolean(busy)}
                      >
                        Send friend request
                      </button>
                    )}
                    {searchResult.relationship === 'outgoing' && searchResult.requestId && (
                      <button
                        type="button"
                        className="quiet"
                        onClick={() => { void cancelFriendRequest(searchResult.requestId as string); }}
                        disabled={Boolean(busy)}
                      >
                        Cancel request
                      </button>
                    )}
                    {searchResult.relationship === 'incoming' && searchResult.requestId && (
                      <>
                        <button
                          type="button"
                          className="primary"
                          onClick={() => {
                            void acceptFriendRequest(searchResult.requestId as string, searchResult);
                          }}
                          disabled={Boolean(busy)}
                        >
                          Accept friend request
                        </button>
                        <button
                          type="button"
                          className="quiet"
                          onClick={() => {
                            void declineFriendRequest(searchResult.requestId as string, searchResult);
                          }}
                          disabled={Boolean(busy)}
                        >
                          Decline friend request
                        </button>
                      </>
                    )}
                    {searchResult.relationship === 'accepted' && (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => { void openPeer(searchResult); }}
                        disabled={Boolean(busy) || threadLoading}
                      >
                        Message {searchResult.displayName}
                      </button>
                    )}
                  </div>
                </>
              )}
            </section>
          )}
        </div>

        <div className="community-card">
          <h3>Friend requests</h3>
          <p className="community-muted">You choose who to accept. No one can message you before you do.</p>
          {requests.length === 0 ? (
            <p className="community-muted">No pending friend requests.</p>
          ) : (
            <ul className="peers-plain-list">
              {requests.map((request) => (
                <li key={request.id} className="community-row">
                  <div>
                    <strong>{request.peer.displayName}</strong>
                    <p className="community-muted">
                      {request.direction === 'incoming'
                        ? 'Would like to be your friend.'
                        : 'Friend request sent. Waiting for their response.'}
                    </p>
                  </div>
                  {request.direction === 'incoming' ? (
                    <div className="community-actions">
                      <button
                        type="button"
                        className="primary"
                        onClick={() => { void acceptFriendRequest(request.id, request.peer); }}
                        disabled={Boolean(busy)}
                      >
                        Accept
                      </button>
                      <button
                        type="button"
                        className="quiet"
                        onClick={() => { void declineFriendRequest(request.id, request.peer); }}
                        disabled={Boolean(busy)}
                      >
                        Decline
                      </button>
                    </div>
                  ) : (
                    <div className="community-actions">
                      <span className="community-badge">Pending</span>
                      <button
                        type="button"
                        className="quiet"
                        onClick={() => { void cancelFriendRequest(request.id); }}
                        disabled={Boolean(busy)}
                      >
                        Cancel request
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="community-card">
        <h3>Your friends</h3>
        <p className="community-muted">
          Accepted friends can message you privately. Class discussions and class work stay with each class.
        </p>
        {peers.length === 0 ? (
          <p className="community-muted">No friends yet. Find someone by exact username above.</p>
        ) : (
          <ul className="peers-plain-list">
            {peers.map((peer) => (
              <li key={peer.id} className="community-row">
                <span>{peer.displayName}</span>
                <div className="community-actions">
                  {Number(peer.unreadCount) > 0 && (
                    <span className="community-badge">{peer.unreadCount} new</span>
                  )}
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => { void openPeer(peer); }}
                    disabled={Boolean(busy) || threadLoading}
                  >
                    Message {peer.displayName}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="community-card">
        <h3>Messages</h3>
        {!selected ? (
          <p className="community-muted">Choose a friend above to open your conversation.</p>
        ) : (
          <>
            <div className="community-row">
              <h4>Conversation with {selected.displayName}</h4>
              <div className="community-actions">
                {removingId !== selected.id && (
                  <button
                    type="button"
                    className="quiet"
                    onClick={() => { setRemovingId(selected.id); setBlockingId(null); }}
                    disabled={Boolean(busy)}
                  >
                    Remove friend
                  </button>
                )}
                {blockingId !== selected.id && (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => { setBlockingId(selected.id); setRemovingId(null); }}
                    disabled={Boolean(busy)}
                  >
                    Block {selected.displayName}
                  </button>
                )}
              </div>
            </div>

            {removingId === selected.id && (
              <div className="community-row peers-confirm">
                <p>
                  Remove {selected.displayName} from your friends? Your conversation will close. They are not
                  blocked; either of you can send a new friend request later.
                </p>
                <div className="community-actions">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => { void removeFriend(selected); }}
                    disabled={busy === 'unfriend'}
                  >
                    Yes, remove {selected.displayName}
                  </button>
                  <button type="button" className="quiet" onClick={() => setRemovingId(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {blockingId === selected.id && (
              <div className="community-row peers-confirm">
                <p>
                  Block {selected.displayName}? This removes your connection and stops messages and invitations both
                  ways.
                </p>
                <div className="community-actions">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => { void blockPeer(selected); }}
                    disabled={busy === 'block'}
                  >
                    Yes, block {selected.displayName}
                  </button>
                  <button type="button" className="quiet" onClick={() => setBlockingId(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {threadLoading ? (
              <p className="community-muted">Loading messages…</p>
            ) : (
              <>
                {nextCursor && (
                  <button type="button" className="quiet" onClick={() => { void loadOlder(); }} disabled={busy === 'older'}>
                    Load older messages
                  </button>
                )}
                {messages.length === 0 ? (
                  <p className="community-muted">No messages yet. You can start when you are both ready.</p>
                ) : (
                  <ol>
                    {messages.map((message) => (
                      <li key={message.id} className="community-row">
                        <div>
                          <strong>{message.fromMe ? 'You' : selected.displayName}</strong>
                          <span className="community-muted">
                            {' '}· <time dateTime={message.createdAt}>{formatTime(message.createdAt)}</time>
                          </span>
                          <p>{message.body}</p>
                        </div>
                        {!message.fromMe && (
                          <button
                            type="button"
                            className="quiet"
                            onClick={() => {
                              setReportingId(message.id);
                              setReportReason('harassment');
                              setReportDetails('');
                            }}
                          >
                            Report message
                          </button>
                        )}
                        {reportingId === message.id && (
                          <form onSubmit={(event) => { void submitReport(event, message.id); }}>
                            <label htmlFor={`report-reason-${message.id}`}>Reason for report</label>
                            <select
                              id={`report-reason-${message.id}`}
                              value={reportReason}
                              onChange={(event) => setReportReason(event.target.value)}
                            >
                              {REASONS.map(([value, label]) => (
                                <option key={value} value={value}>{label}</option>
                              ))}
                            </select>
                            <label htmlFor={`report-details-${message.id}`}>What happened? (optional)</label>
                            <textarea
                              id={`report-details-${message.id}`}
                              value={reportDetails}
                              onChange={(event) => setReportDetails(event.target.value)}
                              maxLength={1000}
                              rows={2}
                            />
                            <div className="community-actions">
                              <button type="submit" className="primary" disabled={busy === 'report'}>
                                Send report
                              </button>
                              <button type="button" className="quiet" onClick={() => setReportingId(null)}>
                                Cancel
                              </button>
                            </div>
                          </form>
                        )}
                      </li>
                    ))}
                  </ol>
                )}
                <form onSubmit={sendMessage}>
                  <label htmlFor="message-draft">Write a message</label>
                  <textarea
                    id="message-draft"
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    maxLength={2000}
                    rows={2}
                    disabled={Boolean(busy)}
                  />
                  <div className="community-actions">
                    <button type="submit" className="primary" disabled={Boolean(busy) || !draft.trim()}>
                      Send message
                    </button>
                  </div>
                </form>
              </>
            )}
          </>
        )}
      </div>

      <div className="community-card">
        <h3>Blocked</h3>
        {blocks.length === 0 ? (
          <p className="community-muted">You have not blocked anyone.</p>
        ) : (
          <ul className="peers-plain-list">
            {blocks.map((blocked) => (
              <li key={blocked.id} className="community-row">
                <span>{blocked.peer.displayName}</span>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => { void unblockPeer(blocked); }}
                  disabled={Boolean(busy)}
                >
                  Unblock {blocked.peer.displayName}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="community-card">
        <h3>Class practice leaderboard</h3>
        <p className="community-muted">
          Optional and private by default. It stays secondary to friends and conversation. Only classmates who opt in
          appear. Practice points are not grades.
        </p>
        {classes.length === 0 ? (
          <p className="community-muted">You need an approved class to use the leaderboard.</p>
        ) : (
          <>
            <label htmlFor="leaderboard-class">Class</label>
            <select
              id="leaderboard-class"
              value={classId}
              onChange={(event) => setClassId(event.target.value)}
            >
              {classes.map((classChoice) => (
                <option key={classChoice.id} value={classChoice.id}>
                  {classChoice.title}{classChoice.period ? ` · Period ${classChoice.period}` : ''}
                </option>
              ))}
            </select>
            <div className="community-row">
              <label htmlFor="leaderboard-optin">
                <input
                  id="leaderboard-optin"
                  type="checkbox"
                  checked={optedIn}
                  onChange={(event) => { void toggleLeaderboard(event.target.checked); }}
                  disabled={busy === 'optin'}
                />
                {' '}Show my practice points on my class leaderboard
              </label>
            </div>
            {boardLoading && <p className="community-muted">Loading leaderboard…</p>}
            {board && !boardLoading && (
              <>
                {board.items.length === 0 ? (
                  <p className="community-muted">No classmates have opted in yet. Choosing to appear is optional.</p>
                ) : (
                  <table>
                    <caption>Practice points for {board.class.title}</caption>
                    <thead>
                      <tr>
                        <th scope="col">Rank</th>
                        <th scope="col">Student</th>
                        <th scope="col">Practice points</th>
                        <th scope="col">Practice events</th>
                      </tr>
                    </thead>
                    <tbody>
                      {board.items.map((entry) => (
                        <tr key={entry.userId}>
                          <td>{entry.rank}</td>
                          <td>{entry.displayName}{entry.isMe ? ' (you)' : ''}</td>
                          <td>{entry.points}</td>
                          <td>{entry.practiceCount}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {board.me.optedIn && !board.items.some((entry) => entry.isMe) && (
                  <p className="community-muted">
                    Your standing: {board.me.rank ? `#${board.me.rank}` : 'not ranked yet'} · {board.me.points} points
                  </p>
                )}
                <p className="community-muted">{board.notice}</p>
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
