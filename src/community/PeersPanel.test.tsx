import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PeersPanel } from './PeersPanel';
import type { Viewer } from './api';

const viewer: Viewer = {
  id: 'u-ana',
  username: 'ana.lee',
  displayName: 'Ana Lee',
  role: 'student',
  campus: 'rdhs',
  verified: true,
  leaderboardOptIn: false
};

interface RouteResult {
  status?: number;
  body: unknown;
}

type Handler = (init: RequestInit) => RouteResult | Promise<RouteResult>;

function installFetch(routes: Record<string, Handler>) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    calls.push({
      url,
      method,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    });
    const handler = routes[`${method} ${url}`] ?? routes[url];
    if (!handler) throw new Error(`Unexpected request: ${method} ${url}`);
    const result = await handler(init);
    return new Response(JSON.stringify(result.body), {
      status: result.status ?? 200,
      headers: { 'content-type': 'application/json' }
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

function baseRoutes(overrides: Record<string, Handler> = {}) {
  return {
    'GET /api/peers': () => ({ body: { items: [] } }),
    'GET /api/peers/requests': () => ({ body: { items: [] } }),
    'GET /api/blocks': () => ({ body: { items: [] } }),
    'GET /api/leaderboard/classes': () => ({ body: { items: [] } }),
    ...overrides
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const riley = { id: 'u-riley', displayName: 'Riley Chen' };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (navigator as unknown as { geolocation?: unknown }).geolocation;
});

describe('PeersPanel', () => {
  it('finds a friend by exact username and sends a request from the preview', async () => {
    const geolocationRead = vi.fn();
    const watchPosition = vi.fn();
    const getCurrentPosition = vi.fn();
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      get: () => {
        geolocationRead();
        return { watchPosition, getCurrentPosition };
      }
    });

    const { calls } = installFetch(baseRoutes({
      'GET /api/peers/lookup?username=riley.chen': () => ({
        body: {
          item: { ...riley, relationship: 'none', requestId: null }
        }
      }),
      'POST /api/peers/invites': () => ({
        body: {
          item: {
            id: 'conn-1',
            status: 'pending',
            direction: 'outgoing',
            createdAt: '2026-09-02T12:00:00.000Z',
            peer: riley
          }
        }
      })
    }));

    const user = userEvent.setup();
    render(<PeersPanel user={viewer} />);

    expect(await screen.findByRole('heading', { name: 'Friends' })).toBeInTheDocument();
    expect(screen.queryByText(/There is no student search/)).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Find a friend by exact username'), 'riley.chen');
    await user.click(screen.getByRole('button', { name: 'Find friend' }));

    const result = await screen.findByRole('region', { name: 'Friend search result' });
    expect(await within(result).findByText('Riley Chen')).toBeInTheDocument();
    expect(within(result).getByText('Not connected yet.')).toBeInTheDocument();
    // The preview is a relationship state, not live presence or school data.
    expect(within(result).queryByText(/online|last seen|period \d|room \d|biology|chemistry/i)).not.toBeInTheDocument();

    await user.click(within(result).getByRole('button', { name: 'Send friend request' }));

    expect(await screen.findByText('Friend request sent to Riley Chen.')).toBeInTheDocument();
    expect(within(result).getByText(/Friend request pending/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Cancel request' })).toHaveLength(2);
    expect(screen.getByText('Friend request sent. Waiting for their response.')).toBeInTheDocument();
    expect(calls).toContainEqual({
      url: '/api/peers/invites',
      method: 'POST',
      body: { username: 'riley.chen' }
    });
    expect(geolocationRead).not.toHaveBeenCalled();
    expect(watchPosition).not.toHaveBeenCalled();
    expect(getCurrentPosition).not.toHaveBeenCalled();
  });

  it('accepts an incoming friend request from the search result and opens the friend list', async () => {
    const { calls } = installFetch(baseRoutes({
      'GET /api/peers/lookup?username=ana.lee': () => ({
        body: {
          item: { ...riley, relationship: 'incoming', requestId: 'req-search' }
        }
      }),
      'POST /api/peers/requests/req-search/accept': () => ({ body: { item: riley } })
    }));

    const user = userEvent.setup();
    render(<PeersPanel user={{ ...viewer, username: 'ben.park', displayName: 'Ben Park', id: 'u-ben' }} />);
    await screen.findByRole('heading', { name: 'Friends' });
    await user.type(screen.getByLabelText('Find a friend by exact username'), 'ana.lee');
    await user.click(screen.getByRole('button', { name: 'Find friend' }));

    const result = await screen.findByRole('region', { name: 'Friend search result' });
    expect(within(result).getByText(/Riley Chen sent you a friend request/)).toBeInTheDocument();
    await user.click(within(result).getByRole('button', { name: 'Accept friend request' }));

    expect(await screen.findByText(/You are now connected with Riley Chen/)).toBeInTheDocument();
    expect(within(result).getByText("You're friends. Your conversation is private.")).toBeInTheDocument();
    expect(within(result).getByRole('button', { name: 'Message Riley Chen' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Message Riley Chen' })).toHaveLength(2);
    expect(calls).toContainEqual({
      url: '/api/peers/requests/req-search/accept',
      method: 'POST',
      body: {}
    });
  });

  it('cancels an outgoing request from the preview without implying a decline', async () => {
    const { calls } = installFetch(baseRoutes({
      'GET /api/peers/lookup?username=riley.chen': () => ({
        body: {
          item: { ...riley, relationship: 'outgoing', requestId: 'req-9' }
        }
      }),
      'GET /api/peers/requests': () => ({
        body: {
          items: [{
            id: 'req-9',
            status: 'pending',
            direction: 'outgoing',
            createdAt: '2026-09-01T12:00:00.000Z',
            peer: riley
          }]
        }
      }),
      'DELETE /api/peers/requests/req-9': () => ({ body: { item: { id: 'req-9', cancelled: true } } })
    }));

    const user = userEvent.setup();
    render(<PeersPanel user={viewer} />);
    await screen.findByRole('heading', { name: 'Friends' });
    await user.type(screen.getByLabelText('Find a friend by exact username'), 'riley.chen');
    await user.click(screen.getByRole('button', { name: 'Find friend' }));

    const result = await screen.findByRole('region', { name: 'Friend search result' });
    await within(result).findByText('Riley Chen');
    await user.click(within(result).getByRole('button', { name: 'Cancel request' }));

    expect(await screen.findByText('Friend request cancelled.')).toBeInTheDocument();
    expect(within(result).getByText('Not connected yet.')).toBeInTheDocument();
    expect(screen.queryByText('Friend request sent. Waiting for their response.')).not.toBeInTheDocument();
    expect(calls).toContainEqual({
      url: '/api/peers/requests/req-9',
      method: 'DELETE',
      body: undefined
    });
  });

  it('drops stale lookup results when the query changes and a late response arrives', async () => {
    let resolveLate: ((value: RouteResult) => void) | null = null;
    const firstLookup = new Promise<RouteResult>((resolve) => { resolveLate = resolve; });

    const { calls } = installFetch(baseRoutes({
      'GET /api/peers/lookup?username=ana.first': () => firstLookup,
      'GET /api/peers/lookup?username=riley.chen': () => ({
        body: { item: { ...riley, relationship: 'none', requestId: null } }
      })
    }));

    const user = userEvent.setup();
    render(<PeersPanel user={viewer} />);
    await screen.findByRole('heading', { name: 'Friends' });
    const input = screen.getByLabelText('Find a friend by exact username');

    await user.type(input, 'ana.first');
    await user.click(screen.getByRole('button', { name: 'Find friend' }));
    await waitFor(() => expect(resolveLate).toBeTypeOf('function'));

    await user.clear(input);
    await user.type(input, 'riley.chen');
    expect(screen.queryByRole('region', { name: 'Friend search result' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Find friend' }));

    const result = await screen.findByRole('region', { name: 'Friend search result' });
    expect(await within(result).findByText('Riley Chen')).toBeInTheDocument();
    expect(calls.filter((call) => call.url.startsWith('/api/peers/lookup'))).toHaveLength(2);

    resolveLate!({
      body: { item: { id: 'u-late', displayName: 'Ana First', relationship: 'none', requestId: null } }
    });
    await waitFor(() => {
      expect(screen.queryByText('Ana First')).not.toBeInTheDocument();
    });
    expect(within(result).getByText('Riley Chen')).toBeInTheDocument();

    // Editing the query clears the preview immediately, before another search.
    await user.type(input, 'x');
    expect(screen.queryByRole('region', { name: 'Friend search result' })).not.toBeInTheDocument();
    expect(screen.queryByText('Riley Chen')).not.toBeInTheDocument();
  });

  it('clears a pending lookup when the signed-in account changes', async () => {
    const pending = deferred<RouteResult>();
    installFetch(baseRoutes({
      'GET /api/peers/lookup?username=riley.chen': () => pending.promise
    }));

    const user = userEvent.setup();
    const { rerender } = render(<PeersPanel user={viewer} />);
    await screen.findByRole('heading', { name: 'Friends' });
    await user.type(screen.getByLabelText('Find a friend by exact username'), 'riley.chen');
    await user.click(screen.getByRole('button', { name: 'Find friend' }));

    rerender(<PeersPanel user={{ ...viewer, id: 'u-ben', username: 'ben.park', displayName: 'Ben Park' }} />);
    pending.resolve({
      body: { item: { ...riley, relationship: 'none', requestId: null } }
    });

    await waitFor(() => {
      expect(screen.queryByText('Riley Chen')).not.toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Friend search result' })).not.toBeInTheDocument();
    });
    expect(screen.getByLabelText('Find a friend by exact username')).toHaveValue('');
  });

  it('shows a neutral empty result for unknown, blocked or ineligible usernames', async () => {
    installFetch(baseRoutes({
      'GET /api/peers/lookup?username=hidden.account': () => ({ body: { item: null } })
    }));

    const user = userEvent.setup();
    render(<PeersPanel user={viewer} />);
    await screen.findByRole('heading', { name: 'Friends' });
    await user.type(screen.getByLabelText('Find a friend by exact username'), 'hidden.account');
    await user.click(screen.getByRole('button', { name: 'Find friend' }));

    const result = await screen.findByRole('region', { name: 'Friend search result' });
    expect(within(result).getByText(/No eligible student found for that exact username/)).toBeInTheDocument();
    expect(within(result).queryByRole('button', { name: /Send friend request|Accept|Decline|Message/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(result.textContent).not.toMatch(/blocked|unverified|wrong campus|does not exist/i);
  });

  it('loads requests and accepts a classmate through the real route', async () => {
    let accepted = false;
    const { calls } = installFetch(baseRoutes({
      'GET /api/peers/requests': () => ({
        body: {
          items: accepted ? [] : [{
            id: 'req-1',
            status: 'pending',
            direction: 'incoming',
            createdAt: '2026-09-01T12:00:00.000Z',
            peer: riley
          }]
        }
      }),
      'GET /api/peers': () => ({
        body: { items: accepted ? [{ ...riley, since: '2026-09-01T12:00:00.000Z', unreadCount: 0 }] : [] }
      }),
      'POST /api/peers/requests/req-1/accept': () => {
        accepted = true;
        return { body: { item: riley } };
      }
    }));

    const user = userEvent.setup();
    render(<PeersPanel user={viewer} />);

    expect(await screen.findByRole('heading', { name: 'Friends' })).toBeInTheDocument();
    expect(await screen.findByText('Riley Chen')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Accept' }));

    expect(await screen.findByText(/You are now connected with Riley Chen/)).toBeInTheDocument();
    expect(calls).toContainEqual({
      url: '/api/peers/requests/req-1/accept',
      method: 'POST',
      body: {}
    });
    expect(screen.queryByRole('button', { name: 'Accept' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Message Riley Chen' })).toBeInTheDocument();
  });

  it('opens a conversation, marks it read and sends a message', async () => {
    const { calls } = installFetch(baseRoutes({
      'GET /api/peers': () => ({
        body: { items: [{ ...riley, unreadCount: 1 }] }
      }),
      'GET /api/messages/u-riley': () => ({
        body: {
          items: [{
            id: 'm-1',
            fromMe: false,
            body: 'Want to review cell parts?',
            createdAt: '2026-09-03T12:00:00.000Z',
            readAt: null
          }],
          nextCursor: null,
          peer: riley
        }
      }),
      'POST /api/messages/u-riley/read': () => ({ body: { item: { updated: 1 } } }),
      'POST /api/messages/u-riley': () => ({
        body: {
          item: {
            id: 'm-2',
            fromMe: true,
            body: 'Yes, after dinner.',
            createdAt: '2026-09-03T12:01:00.000Z',
            readAt: null
          }
        }
      })
    }));

    const user = userEvent.setup();
    render(<PeersPanel user={viewer} />);

    await user.click(await screen.findByRole('button', { name: 'Message Riley Chen' }));
    expect(await screen.findByText('Want to review cell parts?')).toBeInTheDocument();
    expect(calls).toContainEqual({ url: '/api/messages/u-riley/read', method: 'POST', body: {} });

    await user.type(screen.getByLabelText('Write a message'), 'Yes, after dinner.');
    await user.click(screen.getByRole('button', { name: 'Send message' }));

    expect(await screen.findByText('Yes, after dinner.')).toBeInTheDocument();
    expect(calls).toContainEqual({
      url: '/api/messages/u-riley',
      method: 'POST',
      body: { body: 'Yes, after dinner.' }
    });
    expect(screen.getByText('Message sent.')).toBeInTheDocument();
  });

  it('removes a friend after confirmation without blocking them', async () => {
    const { calls } = installFetch(baseRoutes({
      'GET /api/peers': () => ({ body: { items: [{ ...riley, unreadCount: 0 }] } }),
      'GET /api/messages/u-riley': () => ({
        body: { items: [], nextCursor: null, peer: riley }
      }),
      'DELETE /api/peers/connections/u-riley': () => ({
        body: { item: { id: 'u-riley', removed: true } }
      })
    }));

    const user = userEvent.setup();
    render(<PeersPanel user={viewer} />);
    await user.click(await screen.findByRole('button', { name: 'Message Riley Chen' }));
    await screen.findByText('No messages yet. You can start when you are both ready.');

    await user.click(screen.getByRole('button', { name: 'Remove friend' }));
    expect(screen.getByText(/They are not blocked/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Yes, remove Riley Chen' }));

    expect(await screen.findByText(/Riley Chen removed from your friends/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Message Riley Chen' })).not.toBeInTheDocument();
    expect(screen.getByText('No friends yet. Find someone by exact username above.')).toBeInTheDocument();
    expect(calls).toContainEqual({
      url: '/api/peers/connections/u-riley',
      method: 'DELETE',
      body: undefined
    });
  });

  it('reports one message and blocks the peer after confirmation', async () => {
    const { calls } = installFetch(baseRoutes({
      'GET /api/peers': () => ({ body: { items: [{ ...riley, unreadCount: 1 }] } }),
      'GET /api/messages/u-riley': () => ({
        body: {
          items: [{
            id: 'm-9',
            fromMe: false,
            body: 'A message that felt unsafe.',
            createdAt: '2026-09-04T12:00:00.000Z',
            readAt: null
          }],
          nextCursor: null,
          peer: riley
        }
      }),
      'POST /api/messages/u-riley/read': () => ({ body: { item: { updated: 1 } } }),
      'POST /api/reports': () => ({
        body: { item: { id: 'rep-1', kind: 'message', status: 'open', createdAt: '2026-09-04T12:05:00.000Z' } }
      }),
      'POST /api/blocks': () => ({
        body: {
          item: {
            id: 'blk-1',
            peer: riley,
            createdAt: '2026-09-04T12:06:00.000Z'
          }
        }
      })
    }));

    const user = userEvent.setup();
    render(<PeersPanel user={viewer} />);

    await user.click(await screen.findByRole('button', { name: 'Message Riley Chen' }));
    await user.click(await screen.findByRole('button', { name: 'Report message' }));

    await user.selectOptions(screen.getByLabelText('Reason for report'), 'spam');
    await user.type(screen.getByLabelText('What happened? (optional)'), 'Repeated messages I asked them to stop.');
    await user.click(screen.getByRole('button', { name: 'Send report' }));

    expect(await screen.findByText(/Report sent to staff/)).toBeInTheDocument();
    expect(calls).toContainEqual({
      url: '/api/reports',
      method: 'POST',
      body: {
        kind: 'message',
        sourceId: 'm-9',
        reason: 'spam',
        details: 'Repeated messages I asked them to stop.'
      }
    });

    await user.click(screen.getByRole('button', { name: 'Block Riley Chen' }));
    expect(screen.getByText(/This removes your connection/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Yes, block Riley Chen' }));

    expect(await screen.findByText(/Riley Chen is blocked/)).toBeInTheDocument();
    expect(calls).toContainEqual({ url: '/api/blocks', method: 'POST', body: { peerId: 'u-riley' } });
    expect(screen.queryByText('A message that felt unsafe.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unblock Riley Chen' })).toBeInTheDocument();
  });

  it('shows class practice points and persists an opt-in choice', async () => {
    let optedIn = false;
    const board = () => ({
      items: optedIn
        ? [
          { rank: 1, userId: 'u-ana', displayName: 'Ana Lee', points: 120, practiceCount: 3, isMe: true },
          { rank: 2, userId: 'u-riley', displayName: 'Riley Chen', points: 80, practiceCount: 2, isMe: false }
        ]
        : [
          { rank: 1, userId: 'u-riley', displayName: 'Riley Chen', points: 80, practiceCount: 2, isMe: false }
        ],
      class: { id: 'class-1', title: 'Biology' },
      period: { days: 7, from: '2026-09-01T00:00:00.000Z', to: '2026-09-08T00:00:00.000Z' },
      me: { rank: optedIn ? 1 : null, points: optedIn ? 120 : 0, practiceCount: optedIn ? 3 : 0, optedIn },
      notice: 'Practice points come from completed practice on this class\'s study sets. They are not grades.'
    });
    const { calls } = installFetch(baseRoutes({
      'GET /api/leaderboard/classes': () => ({
        body: { items: [{ id: 'class-1', title: 'Biology', subject: 'Science', period: '3' }] }
      }),
      'GET /api/leaderboard?classId=class-1&days=7': () => ({ body: board() }),
      'PATCH /api/me': () => {
        optedIn = true;
        return { body: { user: { leaderboardOptIn: true } } };
      }
    }));

    const user = userEvent.setup();
    render(<PeersPanel user={viewer} />);

    const table = await screen.findByRole('table');
    expect(within(table).getByText('Riley Chen')).toBeInTheDocument();
    expect(within(table).getByText('80')).toBeInTheDocument();
    expect(screen.getByText(/Practice points are not grades/)).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /grade/i })).not.toBeInTheDocument();

    const checkbox = screen.getByRole('checkbox', { name: /Show my practice points/ });
    expect(checkbox).not.toBeChecked();
    await user.click(checkbox);

    expect(await screen.findByText('You are on your class practice leaderboard. You can leave at any time.')).toBeInTheDocument();
    expect(calls).toContainEqual({
      url: '/api/me',
      method: 'PATCH',
      body: { leaderboardOptIn: true }
    });
    expect(await screen.findByText('Ana Lee (you)')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByText('120')).toBeInTheDocument();
  });

  it('keeps server errors visible instead of pretending an action worked', async () => {
    installFetch(baseRoutes({
      'GET /api/peers/requests': () => ({
        body: {
          items: [{
            id: 'req-2',
            status: 'pending',
            direction: 'incoming',
            createdAt: '2026-09-01T12:00:00.000Z',
            peer: riley
          }]
        }
      }),
      'POST /api/peers/requests/req-2/accept': () => ({
        status: 403,
        body: { error: 'That friend request cannot be accepted. You both need verified, approved accounts at the same school.' }
      })
    }));

    const user = userEvent.setup();
    render(<PeersPanel user={viewer} />);
    await user.click(await screen.findByRole('button', { name: 'Accept' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That friend request cannot be accepted. You both need verified, approved accounts at the same school.'
    );
    expect(screen.queryByText(/You are now connected/)).not.toBeInTheDocument();
  });

  it('does not request peer data for an adult account', async () => {
    const { fetchMock } = installFetch({});
    render(<PeersPanel user={{ ...viewer, role: 'teacher' }} />);
    expect(screen.getByText(/Friend requests and messaging are for approved students/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
