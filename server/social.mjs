/**
 * Social domain: peer connections, student messaging, blocks, reports and the
 * opt-in class practice leaderboard.
 *
 * Safety rules implemented here (see social-api.md):
 * - No student directory. A connection starts only by exact username lookup
 *   or invitation.
 * - Both people must be verified, currently approved students at the same
 *   campus. They may be in different classes; class content stays separately
 *   gated by class membership.
 * - Messaging requires an accepted connection and is student-to-student only.
 * - A block by either person stops both directions, challenges and invitations
 *   immediately, and removes the connection so unblocking does not reopen chat.
 * - Reports snapshot only the reported item. A message report with no shared
 *   class has no class scope, so only verified admins can review it. Teachers
 *   are limited to reports tied to their own class, and reporter identity is
 *   not part of staff-facing report metadata.
 * - Leaderboards are class-only, opt-in, built from server-written practice
 *   events and bounded to fixed activity credit per eligible set/day. No
 *   client XP, no accuracy ranking and no school grade ranking.
 */
import { id, now, fail, str, oneOf } from './utils.mjs';
import { policyAllows } from './school-admin.mjs';
import {
  classAccess, isApprovedStudent, isClassMember, linkedChild, requireVerified
} from './access.mjs';

const REPORT_KINDS = Object.freeze(['message', 'set', 'classPost']);
const REPORT_REASONS = Object.freeze(['harassment', 'bullying', 'spam', 'unsafe', 'other']);
const REPORT_STATUSES = Object.freeze(['open', 'reviewed', 'dismissed']);
const MESSAGE_MAX = 2000;
const MESSAGE_PAGE_DEFAULT = 30;
const MESSAGE_PAGE_MAX = 100;
const LEADERBOARD_MAX_ROWS = 100;
// Participation-only credit: one fixed credit per distinct eligible set/day,
// and at most this many set-days count in a period. Replays never add points.
const LEADERBOARD_POINTS_PER_SET_DAY = 10;
const LEADERBOARD_MAX_COUNTED_SET_DAYS = 10;
const USERNAME_MAX = 24;
// Friend lookup is exact-match only. Per-account buckets stop someone from
// walking a list of usernames or spamming invitations even when every miss is
// deliberately neutral.
const LOOKUP_LIMIT = 20;
const LOOKUP_WINDOW_MS = 60 * 1000;
const INVITE_LIMIT = 8;
const INVITE_WINDOW_MS = 10 * 60 * 1000;

// ------------------------------------------------------------------ helpers

const socialWindows = new WeakMap();

function socialBuckets(store) {
  let buckets = socialWindows.get(store);
  if (!buckets) {
    buckets = new Map();
    socialWindows.set(store, buckets);
  }
  const stamp = Date.now();
  if (buckets.size > 1000) {
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= stamp) buckets.delete(key);
    }
  }
  return buckets;
}

function consumeSocialLimit(store, res, key, max, windowMs, message) {
  const buckets = socialBuckets(store);
  const stamp = Date.now();
  let bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= stamp) {
    bucket = { count: 0, resetAt: stamp + windowMs };
    buckets.set(key, bucket);
  }
  if (bucket.count >= max) {
    const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - stamp) / 1000));
    if (res && !res.headersSent) res.setHeader('Retry-After', String(retryAfter));
    throw fail(429, message);
  }
  bucket.count += 1;
}

function connectionId(a, b) {
  return [a, b].sort().join(':');
}

function blockId(fromId, toId) {
  return `${fromId}:${toId}`;
}

function findUserByUsername(store, username) {
  const wanted = String(username).trim().toLowerCase();
  if (!wanted) return null;
  return store.list('users').find((user) => user.username === wanted) ?? null;
}

/** Peer DTOs carry a display name only: never username, email, campus or role. */
function peerDto(user) {
  return user ? { id: user.id, displayName: user.displayName } : null;
}

function blockBetween(store, a, b) {
  const direct = store.get('blocks', blockId(a, b)) ?? store.get('blocks', blockId(b, a));
  if (direct) return direct;
  // Imports/tests may seed a block with a different id; never miss a real block
  // just because its id was not produced by this module.
  return store.list('blocks').find((block) => (
    (block.fromId === a && block.toId === b) || (block.fromId === b && block.toId === a)
  )) ?? null;
}

function getConnection(store, a, b) {
  const direct = store.get('connections', connectionId(a, b));
  if (direct
    && ((direct.fromId === a && direct.toId === b) || (direct.fromId === b && direct.toId === a))) {
    return direct;
  }
  // Imports/tests may seed a connection with a different id. Match the pair
  // rather than assuming this module was the only writer.
  const matches = store.list('connections').filter((connection) => (
    (connection.fromId === a && connection.toId === b)
    || (connection.fromId === b && connection.toId === a)
  ));
  return matches.find((connection) => connection.status === 'accepted') ?? matches[0] ?? null;
}

function deletePairConnections(store, a, b) {
  for (const connection of store.list('connections')) {
    const pair = (connection.fromId === a && connection.toId === b)
      || (connection.fromId === b && connection.toId === a);
    if (pair) store.delete('connections', connection.id);
  }
}

function approvedClassIds(store, user) {
  const ids = new Set();
  for (const membership of store.list('memberships')) {
    if (membership.userId !== user.id || membership.status !== 'approved') continue;
    if (isClassMember(store, user, membership.classId)) ids.add(membership.classId);
  }
  return ids;
}

function sharedApprovedClass(store, a, b) {
  // Still used for report class attribution and the legacy "classmate" block
  // permission. Friend eligibility itself is sameCampusEligibleStudents.
  if (!a || !b || a.id === b.id) return null;
  if (a.role !== 'student' || b.role !== 'student') return null;
  if (!isApprovedStudent(store, a) || !isApprovedStudent(store, b)) return null;
  const rightIds = approvedClassIds(store, b);
  for (const classId of approvedClassIds(store, a)) {
    if (!rightIds.has(classId)) continue;
    const classroom = store.get('classes', classId);
    if (classroom && !classroom.archived && classroom.campus === a.campus && classroom.campus === b.campus) {
      return classroom;
    }
  }
  return null;
}

/**
 * Friend eligibility is intentionally broader than classroom access: two
 * verified, currently approved students at the same campus may connect even
 * when they are in different classes. Each must still have a live approved
 * membership in a non-archived class on their own campus; a signup, campus
 * value, pending/removed membership or unverified account is never enough.
 * Classroom content remains gated separately by class membership.
 */
function sameCampusEligibleStudents(store, a, b) {
  if (!a || !b || a.id === b.id) return false;
  if (a.role !== 'student' || b.role !== 'student') return false;
  if (!a.campus || a.campus !== b.campus) return false;
  if (!isApprovedStudent(store, a) || !isApprovedStudent(store, b)) return false;
  return true;
}

function requireEligibleStudent(store, user) {
  if (!user || user.role !== 'student' || !user.verified || !isApprovedStudent(store, user)) {
    throw fail(403, 'Friend connections and messages are for verified, approved students with a current class at the same school.');
  }
}

// ---------------------------------------------------- share relationship checks
//
// Reports must not turn a stale setShares row into a way around a revoked
// relationship. This mirrors study's live share gate without importing
// study.mjs (study dynamically imports social, so a static reverse import would
// be circular). Every branch re-reads current users/classes/links.

const SHARE_ROLES = new Set(['student', 'teacher', 'parent']);

function teachesCurrentPupil(store, teacher, pupil) {
  if (!pupil?.verified || pupil.role !== 'student') return false;
  for (const membership of store.list('memberships')) {
    if (membership.userId !== pupil.id || membership.status !== 'approved') continue;
    const classroom = store.get('classes', membership.classId);
    if (!classroom || classroom.archived || classroom.teacherId !== teacher.id) continue;
    if (isClassMember(store, pupil, classroom.id)) return true;
  }
  return false;
}

function linkedParentChild(store, parent, child) {
  if (!parent?.verified || parent.role !== 'parent') return false;
  if (!child?.verified || child.role !== 'student') return false;
  return linkedChild(store, parent, child.id);
}

function teacherParentThroughChild(store, teacher, parent) {
  if (!teacher?.verified || teacher.role !== 'teacher') return false;
  if (!parent?.verified || parent.role !== 'parent') return false;
  for (const classroom of store.list('classes')) {
    if (classroom.teacherId !== teacher.id || classroom.archived) continue;
    for (const link of store.list('familyLinks')) {
      if (link.parentId !== parent.id || link.status !== 'approved') continue;
      const child = store.get('users', link.childId);
      if (!child || !child.verified || child.role !== 'student') continue;
      if (isClassMember(store, child, classroom.id)) return true;
    }
  }
  return false;
}

function verifiedAdultPeers(a, b) {
  if (!a?.verified || !b?.verified) return false;
  if (!['teacher', 'parent'].includes(a.role) || !['teacher', 'parent'].includes(b.role)) return false;
  if (!a.campus || a.campus !== b.campus) return false;
  return !(
    (a.role === 'teacher' && b.role === 'parent')
    || (a.role === 'parent' && b.role === 'teacher')
  );
}

function currentShareRelationship(store, ownerInput, targetInput, set) {
  if (!set || !ownerInput?.id || !targetInput?.id) return false;
  const owner = store.get('users', ownerInput.id);
  const target = store.get('users', targetInput.id);
  if (!owner || !target || owner.id === target.id) return false;
  if (owner.id !== set.ownerId) return false;
  if (!SHARE_ROLES.has(owner.role) || !SHARE_ROLES.has(target.role)) return false;
  if (!owner.verified || !target.verified) return false;
  if (owner.role === 'student' && target.role === 'student') {
    return arePeers(store, owner, target);
  }
  if ((owner.role === 'teacher' && target.role === 'student')
    || (owner.role === 'student' && target.role === 'teacher')) {
    const teacher = owner.role === 'teacher' ? owner : target;
    const pupil = owner.role === 'student' ? owner : target;
    return teachesCurrentPupil(store, teacher, pupil);
  }
  if ((owner.role === 'parent' && target.role === 'student')
    || (owner.role === 'student' && target.role === 'parent')) {
    const parent = owner.role === 'parent' ? owner : target;
    const child = owner.role === 'student' ? owner : target;
    return linkedParentChild(store, parent, child);
  }
  if ((owner.role === 'teacher' && target.role === 'parent')
    || (owner.role === 'parent' && target.role === 'teacher')) {
    const teacher = owner.role === 'teacher' ? owner : target;
    const parent = owner.role === 'parent' ? owner : target;
    return teacherParentThroughChild(store, teacher, parent);
  }
  return verifiedAdultPeers(owner, target);
}

function requireStudentAccount(user) {
  if (!user || user.role !== 'student' || !user.verified) {
    throw fail(403, 'Peer connections and messages are for approved students.');
  }
}

function unreadCount(store, userId, peerId) {
  return store.list('messages')
    .filter((message) => message.toId === userId && message.fromId === peerId && !message.readAt)
    .length;
}

/**
 * Conversation order must not depend on random UUIDs when two messages are
 * written in the same millisecond. Keep each pair's createdAt strictly
 * increasing; this is message ordering, not presence or activity tracking.
 */
function nextMessageTimestamp(store, a, b) {
  const stamp = Date.now();
  let latest = 0;
  for (const message of store.list('messages')) {
    const pair = (message.fromId === a && message.toId === b)
      || (message.fromId === b && message.toId === a);
    if (!pair) continue;
    const parsed = Date.parse(message.createdAt);
    if (Number.isFinite(parsed) && parsed > latest) latest = parsed;
  }
  return new Date(Math.max(stamp, latest + 1)).toISOString();
}

function dueReportDuplicate(store, reporterId, sourceId) {
  return store.list('reports').some((report) => report.reporterId === reporterId
    && report.sourceId === sourceId && report.status === 'open');
}

function encodeCursor(message) {
  return Buffer.from(JSON.stringify([message.createdAt, message.id]), 'utf8').toString('base64url');
}

function decodeCursor(value) {
  try {
    const parsed = JSON.parse(Buffer.from(String(value), 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 2
      || typeof parsed[0] !== 'string' || typeof parsed[1] !== 'string') {
      throw new Error('bad cursor');
    }
    return { createdAt: parsed[0], id: parsed[1] };
  } catch {
    throw fail(400, 'That message page marker is not valid. Refresh the conversation.');
  }
}

function boundedInteger(value, fallback, min, max, label) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw fail(400, `${label} must be a whole number from ${min} to ${max}.`);
  }
  return number;
}

function textField(record, keys, max = 2000) {
  for (const key of keys) {
    if (typeof record?.[key] === 'string' && record[key].trim()) {
      return record[key].trim().slice(0, max);
    }
  }
  return '';
}

// --------------------------------------------------------------- connections

/**
 * Whether two people may message, share student work or challenge each other.
 * Requires an accepted connection, no block in either direction, and both
 * people to be verified, currently approved students at the same campus.
 * They may be in different classes; classroom access is checked separately.
 * A challenge module can import this; it is also the share-revocation gate for
 * study.
 */
export function arePeers(store, a, b) {
  const leftId = typeof a === 'string' ? a : a?.id;
  const rightId = typeof b === 'string' ? b : b?.id;
  if (!leftId || !rightId || leftId === rightId) return false;
  // Always read current records: a teacher/admin approval, a removed
  // membership or a campus change takes effect immediately even if a caller
  // holds a stale object.
  const left = store.get('users', leftId);
  const right = store.get('users', rightId);
  if (!left || !right) return false;
  if (!sameCampusEligibleStudents(store, left, right)) return false;
  if (blockBetween(store, left.id, right.id)) return false;
  const connection = getConnection(store, left.id, right.id);
  if (!connection || connection.status !== 'accepted') return false;
  return true;
}

function acceptedPeerRows(store, user) {
  const rows = [];
  for (const connection of store.list('connections')) {
    if (connection.status !== 'accepted') continue;
    if (connection.fromId !== user.id && connection.toId !== user.id) continue;
    const peerId = connection.fromId === user.id ? connection.toId : connection.fromId;
    const peer = store.get('users', peerId);
    if (!peer || blockBetween(store, user.id, peer.id)) continue;
    if (!arePeers(store, user, peer)) continue;
    rows.push({
      id: peer.id,
      displayName: peer.displayName,
      since: connection.respondedAt ?? connection.createdAt,
      unreadCount: unreadCount(store, user.id, peer.id)
    });
  }
  return rows.sort((a, b) => a.displayName.localeCompare(b.displayName));
}

function requestRows(store, user) {
  const rows = [];
  for (const connection of store.list('connections')) {
    if (connection.status !== 'pending') continue;
    const incoming = connection.toId === user.id;
    if (!incoming && connection.fromId !== user.id) continue;
    const peerId = incoming ? connection.fromId : connection.toId;
    const peer = store.get('users', peerId);
    if (!peer || blockBetween(store, user.id, peer.id)) continue;
    // A pending request is only useful while both people remain eligible.
    // Revoked membership, unverification, role change or a campus move hides
    // it immediately without revealing why.
    if (!sameCampusEligibleStudents(store, user, peer)) continue;
    rows.push({
      id: connection.id,
      status: connection.status,
      direction: incoming ? 'incoming' : 'outgoing',
      createdAt: connection.createdAt,
      peer: peerDto(peer)
    });
  }
  return rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function registerPeerRoutes(router) {
  router.get('/api/peers', ({ store, user }) => {
    requireEligibleStudent(store, user);
    return { items: acceptedPeerRows(store, user) };
  });

  router.get('/api/peers/requests', ({ store, user }) => {
    requireEligibleStudent(store, user);
    return { items: requestRows(store, user) };
  });

  /**
   * Exact-username friend lookup. Returns one eligible same-campus student and
   * the viewer's existing relationship, or `{item:null}`. There is no prefix,
   * display-name or bulk listing mode and the response never carries class,
   * schedule, room, campus, presence or location data.
   */
  router.get('/api/peers/lookup', ({ store, user, query, res }) => {
    requireEligibleStudent(store, user);
    if (query.username === undefined) throw fail(400, 'Enter the exact username to look up.');
    const username = str(query.username, USERNAME_MAX).toLowerCase();
    consumeSocialLimit(store, res, `lookup:${user.id}`, LOOKUP_LIMIT, LOOKUP_WINDOW_MS,
      'Too many friend searches. Wait a minute and try again.');

    const target = findUserByUsername(store, username);
    if (!target || target.id === user.id) return { item: null };
    if (!sameCampusEligibleStudents(store, user, target)) return { item: null };
    if (blockBetween(store, user.id, target.id)) return { item: null };

    const connection = getConnection(store, user.id, target.id);
    let relationship = 'none';
    let requestId = null;
    if (connection?.status === 'accepted') {
      relationship = 'accepted';
    } else if (connection?.status === 'pending') {
      relationship = connection.fromId === user.id ? 'outgoing' : 'incoming';
      requestId = connection.id;
    } else if (connection?.status === 'declined' && connection.fromId === user.id) {
      // Only the person who sent the declined request is told about it. The
      // recipient sees a neutral not-connected state and may invite later.
      relationship = 'declined';
    }

    return {
      item: {
        id: target.id,
        displayName: target.displayName,
        relationship,
        requestId
      }
    };
  });

  router.post('/api/peers/invites', ({ store, user, body, res }) => {
    requireEligibleStudent(store, user);
    const username = str(body.username, USERNAME_MAX).toLowerCase();
    if (username === user.username) throw fail(400, 'You cannot invite yourself.');
    consumeSocialLimit(store, res, `invite:${user.id}`, INVITE_LIMIT, INVITE_WINDOW_MS,
      'Too many friend requests. Wait a while and try again.');
    const target = findUserByUsername(store, username);
    const neutral = fail(404, 'No eligible student found. Check the exact username.');

    // A neutral response means blocked people cannot confirm a block or discover
    // whether an account exists. Only exact usernames are accepted as input.
    if (!target || target.id === user.id) throw neutral;
    if (!sameCampusEligibleStudents(store, user, target)) throw neutral;
    if (blockBetween(store, user.id, target.id)) throw neutral;

    const existing = getConnection(store, user.id, target.id);
    if (existing) {
      if (existing.status === 'accepted') throw fail(409, 'You are already connected with this person.');
      if (existing.status === 'pending') {
        throw fail(409, existing.toId === user.id
          ? 'This person already invited you. Accept their request instead.'
          : 'An invitation is already pending.');
      }
      if (existing.status === 'declined' && existing.fromId === user.id) {
        throw fail(409, 'That invitation was declined. Give them space rather than sending another.');
      }
    }

    const createdAt = now();
    const connection = {
      id: connectionId(user.id, target.id),
      fromId: user.id,
      toId: target.id,
      status: 'pending',
      createdAt,
      respondedAt: null
    };
    store.put('connections', connection);
    return {
      item: {
        id: connection.id,
        status: 'pending',
        direction: 'outgoing',
        createdAt,
        peer: peerDto(target)
      }
    };
  });

  router.post('/api/peers/requests/:id/accept', ({ store, user, params }) => {
    requireEligibleStudent(store, user);
    const connection = store.get('connections', params.id);
    if (!connection || connection.toId !== user.id || connection.status !== 'pending') {
      throw fail(404, 'That friend request is no longer available.');
    }
    const inviter = store.get('users', connection.fromId);
    if (!inviter || !sameCampusEligibleStudents(store, user, inviter) || blockBetween(store, user.id, inviter.id)) {
      throw fail(403, 'That friend request cannot be accepted. You both need verified, approved accounts at the same school.');
    }
    const updated = { ...connection, status: 'accepted', respondedAt: now() };
    store.put('connections', updated);
    return { item: peerDto(inviter) };
  });

  router.post('/api/peers/requests/:id/decline', ({ store, user, params }) => {
    requireEligibleStudent(store, user);
    const connection = store.get('connections', params.id);
    if (!connection || connection.toId !== user.id || connection.status !== 'pending') {
      throw fail(404, 'That friend request is no longer available.');
    }
    const updated = { ...connection, status: 'declined', respondedAt: now() };
    store.put('connections', updated);
    return { item: { id: updated.id, status: updated.status } };
  });

  // Cancel only your own outgoing pending request. Cleanup stays available to a
  // verified student even if their class membership just changed, mirroring
  // disconnect/block safety behavior.
  router.delete('/api/peers/requests/:id', ({ store, user, params }) => {
    requireStudentAccount(user);
    const connection = store.get('connections', params.id);
    if (!connection || connection.fromId !== user.id || connection.status !== 'pending') {
      throw fail(404, 'That pending friend request was not found.');
    }
    store.delete('connections', connection.id);
    return { item: { id: connection.id, cancelled: true } };
  });

  router.delete('/api/peers/connections/:peerId', ({ store, user, params }) => {
    requireStudentAccount(user);
    const connection = getConnection(store, user.id, params.peerId);
    if (!connection || connection.status !== 'accepted') {
      throw fail(404, 'Peer connection not found.');
    }
    deletePairConnections(store, user.id, params.peerId);
    return { item: { id: params.peerId, removed: true } };
  });

  // ---- blocks
  router.get('/api/blocks', ({ store, user }) => {
    requireStudentAccount(user);
    const items = [];
    for (const block of store.list('blocks')) {
      if (block.fromId !== user.id) continue;
      const peer = store.get('users', block.toId);
      if (!peer) continue;
      items.push({ id: block.id, peer: peerDto(peer), createdAt: block.createdAt });
    }
    return { items: items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))) };
  });

  router.post('/api/blocks', ({ store, user, body }) => {
    // Blocking stays available to a verified student even if a class membership
    // was just removed; safety should not depend on current classroom access.
    requireStudentAccount(user);
    const peerId = str(body.peerId, 100);
    const peer = store.get('users', peerId);
    const missing = fail(404, 'No connection to block was found.');
    if (!peer || peer.id === user.id) throw missing;

    const existing = blockBetween(store, user.id, peer.id);
    if (existing) {
      if (existing.fromId !== user.id) throw missing;
      // Even a block seeded by an import must end the connection, otherwise a
      // later unblock could silently reopen messaging.
      deletePairConnections(store, user.id, peer.id);
      return { item: { id: existing.id, peer: peerDto(peer), createdAt: existing.createdAt } };
    }

    const connection = getConnection(store, user.id, peer.id);
    const messaged = store.list('messages').some((message) => (
      (message.fromId === user.id && message.toId === peer.id)
      || (message.fromId === peer.id && message.toId === user.id)
    ));
    // A student can block a classmate even before they connect or message, but
    // not an arbitrary account id with no relationship to them. A same-campus
    // friend already has a connection; pending requests are connections too.
    if (!connection && !messaged && !sharedApprovedClass(store, user, peer)) throw missing;

    const block = { id: blockId(user.id, peer.id), fromId: user.id, toId: peer.id, createdAt: now() };
    store.tx(() => {
      store.put('blocks', block);
      // A block ends the peer connection. Unblocking does not silently restore
      // messaging or challenge access; both people would need to connect again.
      deletePairConnections(store, user.id, peer.id);
    });
    return { item: { id: block.id, peer: peerDto(peer), createdAt: block.createdAt } };
  });

  router.delete('/api/blocks/:peerId', ({ store, user, params }) => {
    requireStudentAccount(user);
    const block = store.get('blocks', blockId(user.id, params.peerId))
      ?? store.list('blocks').find((row) => row.fromId === user.id && row.toId === params.peerId);
    if (!block) throw fail(404, 'That block was not found.');
    store.tx(() => {
      store.delete('blocks', block.id);
      // Unblocking never restores chat: if a legacy/seeded block left the
      // accepted connection behind, remove it now so access cannot reappear.
      deletePairConnections(store, user.id, params.peerId);
    });
    return { item: { id: params.peerId, unblocked: true } };
  });
}

// ------------------------------------------------------------------ messages

function requireConversation(store, user, peerId) {
  requireEligibleStudent(store, user);
  const peer = store.get('users', peerId);
  if (!peer) throw fail(404, 'That person was not found.');
  if (peer.role !== 'student' || !peer.verified || !isApprovedStudent(store, peer)) {
    throw fail(403, 'Direct messages are only between approved student peers.');
  }
  if (blockBetween(store, user.id, peer.id)) {
    throw fail(403, 'Messaging is not available with this person.');
  }
  const connection = getConnection(store, user.id, peer.id);
  if (!connection || connection.status !== 'accepted' || !arePeers(store, user, peer)) {
    throw fail(403, connection?.status === 'pending'
      ? 'You can message after you both accept the peer invitation.'
      : 'Direct messages are only between accepted student peers.');
  }
  return peer;
}

function registerMessageRoutes(router) {
  router.get('/api/messages/:peerId', ({ store, user, params, query }) => {
    const peer = requireConversation(store, user, params.peerId);
    const limit = boundedInteger(query.limit, MESSAGE_PAGE_DEFAULT, 1, MESSAGE_PAGE_MAX, 'The message page size');
    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);

    const ordered = store.list('messages')
      .filter((message) => (
        (message.fromId === user.id && message.toId === peer.id)
        || (message.fromId === peer.id && message.toId === user.id)
      ))
      .sort((a, b) => {
        const byTime = String(a.createdAt).localeCompare(String(b.createdAt));
        return byTime !== 0 ? byTime : String(a.id).localeCompare(String(b.id));
      });

    let eligible = ordered;
    if (cursor) {
      const index = eligible.findIndex((message) => (
        message.id === cursor.id && message.createdAt === cursor.createdAt
      ));
      if (index < 0) throw fail(400, 'That message page marker is no longer valid. Refresh the conversation.');
      eligible = eligible.slice(0, index);
    }
    const page = eligible.slice(-limit);
    const hasMore = eligible.length > page.length;
    return {
      items: page.map((message) => ({
        id: message.id,
        fromMe: message.fromId === user.id,
        body: message.body,
        createdAt: message.createdAt,
        readAt: message.readAt ?? null
      })),
      nextCursor: hasMore && page.length ? encodeCursor(page[0]) : null,
      peer: peerDto(peer)
    };
  });

  router.post('/api/messages/:peerId', ({ store, user, params, body }) => {
    policyAllows(store, 'peerMessaging');
    const peer = requireConversation(store, user, params.peerId);
    const text = str(body.body, MESSAGE_MAX);
    const message = {
      id: id(),
      connectionId: connectionId(user.id, peer.id),
      fromId: user.id,
      toId: peer.id,
      body: text,
      createdAt: nextMessageTimestamp(store, user.id, peer.id),
      readAt: null
    };
    store.put('messages', message);
    return {
      item: {
        id: message.id,
        fromMe: true,
        body: message.body,
        createdAt: message.createdAt,
        readAt: null
      },
      peer: peerDto(peer)
    };
  });

  router.post('/api/messages/:peerId/read', ({ store, user, params }) => {
    const peer = requireConversation(store, user, params.peerId);
    const readAt = now();
    let updated = 0;
    store.tx(() => {
      for (const message of store.list('messages')) {
        if (message.toId !== user.id || message.fromId !== peer.id || message.readAt) continue;
        store.put('messages', { ...message, readAt });
        updated += 1;
      }
    });
    return { item: { updated } };
  });
}

// ------------------------------------------------------------------- reports

function reportBase(report) {
  return {
    id: report.id,
    kind: report.kind,
    status: report.status,
    reason: report.reason,
    details: report.details ?? '',
    sourceId: report.sourceId,
    classId: report.classId ?? null,
    createdAt: report.createdAt,
    resolvedAt: report.resolvedAt ?? null
  };
}

/**
 * Staff-facing evidence without reporter identity. The reporter is a party to
 * a message and can be the owner/author of a reported record, so any embedded
 * reference that points at the reporter is dropped instead of shipped.
 * Applied consistently to teachers and admins; no staff workflow requires the
 * reporter's identity to review the reported content.
 */
function evidenceForReviewer(report) {
  if (!report.evidence || typeof report.evidence !== 'object') return null;
  const evidence = { ...report.evidence };
  if (evidence.type === 'message') {
    if (evidence.from?.id === report.reporterId) delete evidence.from;
    if (evidence.to?.id === report.reporterId) delete evidence.to;
  }
  if (evidence.type === 'set' && evidence.owner?.id === report.reporterId) delete evidence.owner;
  if (evidence.type === 'classPost' && evidence.author?.id === report.reporterId) delete evidence.author;
  return evidence;
}

function canSeeReport(store, user, report) {
  if (user.role === 'admin') return true;
  if (!report.classId) return false;
  try {
    classAccess(store, user, report.classId, true);
    return true;
  } catch {
    return false;
  }
}

function messageEvidence(store, user, sourceId) {
  const message = store.get('messages', sourceId);
  if (!message || (message.fromId !== user.id && message.toId !== user.id)) return null;
  const sender = store.get('users', message.fromId);
  const recipient = store.get('users', message.toId);
  if (!sender || !recipient) return null;
  const other = message.fromId === user.id ? recipient : sender;
  const classroom = sharedApprovedClass(store, user, other);
  return {
    classId: classroom?.id ?? null,
    evidence: {
      type: 'message',
      messageId: message.id,
      body: String(message.body ?? '').slice(0, MESSAGE_MAX),
      sentAt: message.createdAt,
      from: peerDto(sender),
      to: peerDto(recipient)
    }
  };
}

function setEvidence(store, user, sourceId) {
  const set = store.get('sets', sourceId);
  if (!set) return null;
  let allowed = set.ownerId === user.id;
  if (!allowed && set.ownerId !== user.id && blockBetween(store, user.id, set.ownerId)) {
    // A block revokes peer-dependent set relationships immediately. Do not let
    // the report route become a side channel around a blocked owner.
    return null;
  }
  if (!allowed) {
    const share = store.list('setShares').find((row) => (
      row.setId === set.id && row.userId === user.id
      && !row.revokedAt && (row.status === undefined || row.status === 'active')
      && (row.permission === 'view' || row.permission === 'edit')
    ));
    if (share) {
      const owner = store.get('users', set.ownerId);
      // Re-check the live relationship behind the share. A deleted connection,
      // class move, removed family link, changed class teacher or block makes
      // the share stale even when its row remains.
      allowed = currentShareRelationship(store, owner, user, set);
    }
  }
  if (!allowed && set.published && set.classId) {
    allowed = isClassMember(store, user, set.classId);
  }
  if (!allowed) return null;
  const owner = store.get('users', set.ownerId);
  return {
    classId: set.classId ?? null,
    evidence: {
      type: 'set',
      setId: set.id,
      title: String(set.title ?? '').slice(0, 200),
      subject: String(set.subject ?? '').slice(0, 100),
      published: Boolean(set.published),
      version: Number(set.version) || 1,
      cardCount: Array.isArray(set.cards) ? set.cards.length : 0,
      cards: (Array.isArray(set.cards) ? set.cards : []).slice(0, 3).map((card) => ({
        prompt: String(card?.prompt ?? '').slice(0, 300),
        answer: String(card?.answer ?? '').slice(0, 300)
      })),
      createdAt: set.createdAt ?? null,
      owner: owner ? peerDto(owner) : null
    }
  };
}

function canReadClassRecord(store, user, record) {
  if (!record.classId) return record.authorId === user.id || record.userId === user.id;
  if (isClassMember(store, user, record.classId)) return true;
  if (user.verified && user.role === 'teacher') {
    return store.get('classes', record.classId)?.teacherId === user.id;
  }
  return false;
}

function classPostEvidence(store, user, sourceId) {
  let record = null;
  for (const type of ['classPosts', 'posts', 'discussions', 'classDiscussions']) {
    record = store.get(type, sourceId);
    if (record) break;
  }
  if (!record || !canReadClassRecord(store, user, record)) return null;
  if (record.deletedAt || record.deleted) return null;
  const authorId = record.authorId ?? record.userId ?? null;
  const author = authorId ? store.get('users', authorId) : null;
  return {
    classId: record.classId ?? null,
    evidence: {
      type: 'classPost',
      postId: record.id,
      title: textField(record, ['title'], 200),
      body: textField(record, ['body', 'content', 'text'], 2000),
      createdAt: record.createdAt ?? null,
      author: author ? peerDto(author) : null
    }
  };
}

function registerReportRoutes(router) {
  router.post('/api/reports', ({ store, user, body }) => {
    if (!user) throw fail(401, 'Sign in required.');
    const kind = oneOf(body.kind, REPORT_KINDS);
    const sourceId = str(body.sourceId, 200);
    const reason = oneOf(body.reason, REPORT_REASONS);
    const details = str(body.details, 1000, false);

    let source = null;
    if (kind === 'message') source = messageEvidence(store, user, sourceId);
    if (kind === 'set') source = setEvidence(store, user, sourceId);
    if (kind === 'classPost') source = classPostEvidence(store, user, sourceId);
    if (!source) throw fail(404, 'That content was not found in records you can access.');

    if (dueReportDuplicate(store, user.id, sourceId)) {
      throw fail(409, 'You already reported this. Staff can see the open report.');
    }

    const report = {
      id: id(),
      reporterId: user.id,
      kind,
      sourceId,
      reason,
      details,
      classId: source.classId,
      evidence: source.evidence,
      status: 'open',
      createdAt: now(),
      resolvedAt: null,
      resolvedBy: null
    };
    store.put('reports', report);
    return {
      item: {
        id: report.id,
        kind: report.kind,
        status: report.status,
        createdAt: report.createdAt
      }
    };
  });

  router.get('/api/reports', ({ store, user }) => {
    requireVerified(user, ['teacher', 'admin']);
    const items = store.list('reports')
      .filter((report) => canSeeReport(store, user, report))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .map((report) => reportBase(report));
    return { items };
  });

  router.get('/api/reports/:id', ({ store, user, params }) => {
    requireVerified(user, ['teacher', 'admin']);
    const report = store.get('reports', params.id);
    if (!report || !canSeeReport(store, user, report)) throw fail(404, 'Report not found.');
    return { item: { ...reportBase(report), evidence: evidenceForReviewer(report) } };
  });

  router.patch('/api/reports/:id', ({ store, user, params, body }) => {
    requireVerified(user, ['teacher', 'admin']);
    const report = store.get('reports', params.id);
    if (!report || !canSeeReport(store, user, report)) throw fail(404, 'Report not found.');
    const status = oneOf(body.status, REPORT_STATUSES);
    const updated = {
      ...report,
      status,
      resolvedAt: status === 'open' ? null : now(),
      resolvedBy: status === 'open' ? null : user.id
    };
    store.put('reports', updated);
    return { item: { id: updated.id, status: updated.status, resolvedAt: updated.resolvedAt } };
  });
}

// --------------------------------------------------------------- leaderboard

function registerLeaderboardRoutes(router) {
  router.get('/api/leaderboard/classes', ({ store, user }) => {
    if (user.role !== 'student' || !user.verified) {
      throw fail(403, 'Class leaderboards are for verified students.');
    }
    if (!isApprovedStudent(store, user)) return { items: [] };
    const items = store.list('classes')
      .filter((classroom) => !classroom.archived && isClassMember(store, user, classroom.id))
      .map((classroom) => ({
        id: classroom.id,
        title: classroom.title,
        subject: classroom.subject,
        period: classroom.period
      }))
      .sort((a, b) => String(a.title).localeCompare(String(b.title)));
    return { items };
  });

  router.get('/api/leaderboard', ({ store, user, query }) => {
    requireEligibleStudent(store, user);
    const classId = str(query.classId, 100);
    const classroom = classAccess(store, user, classId);
    if (classroom.archived) throw fail(404, 'Class not found.');
    const days = boundedInteger(query.days, 7, 1, 30, 'The leaderboard period');
    const nowMs = Date.now();
    const fromMs = nowMs - days * 24 * 60 * 60 * 1000;

    const members = new Map();
    for (const membership of store.list('memberships')) {
      if (membership.classId !== classId || membership.status !== 'approved') continue;
      const student = store.get('users', membership.userId);
      if (!student || student.role !== 'student' || !student.verified) continue;
      if (!isClassMember(store, student, classId)) continue;
      if (!student.leaderboardOptIn) continue;
      // Blocks are symmetric for access but the leaderboard is filtered per
      // viewer: only the viewer's own block relationships are hidden, so a
      // third classmate's board is unaffected.
      if (blockBetween(store, user.id, student.id)) continue;
      members.set(student.id, {
        userId: student.id,
        displayName: student.displayName,
        _setDays: new Set()
      });
    }

    for (const event of store.list('practiceEvents')) {
      const entry = members.get(event.userId);
      if (!entry) continue;
      const eventClassId = event.classId ?? store.get('sets', event.setId)?.classId ?? null;
      if (eventClassId !== classId) continue;
      const stamp = Date.parse(event.createdAt);
      if (!Number.isFinite(stamp) || stamp < fromMs || stamp > nowMs + 5 * 60 * 1000) continue;
      const total = Number(event.total);
      if (!Number.isFinite(total) || total <= 0) continue;
      const setId = typeof event.setId === 'string' && event.setId ? event.setId : null;
      if (!setId) continue;
      // Accuracy is deliberately ignored: completing practice earns the same
      // bounded activity credit, so the board never ranks grades or correctness.
      const day = String(event.createdAt).slice(0, 10);
      const key = `${setId}|${day}`;
      if (entry._setDays.has(key)) continue;
      if (entry._setDays.size >= LEADERBOARD_MAX_COUNTED_SET_DAYS) continue;
      entry._setDays.add(key);
    }

    const ranked = [...members.values()]
      .map((entry) => ({
        userId: entry.userId,
        displayName: entry.displayName,
        points: entry._setDays.size * LEADERBOARD_POINTS_PER_SET_DAY,
        // Capped eligible set-days, not raw replay/event count.
        practiceCount: entry._setDays.size
      }))
      .sort((a, b) => {
        if (b.points !== a.points) return b.points - a.points;
        // Ties are ordered deterministically by name. Extra repetitions must
        // never buy a better tie position.
        const byName = a.displayName.localeCompare(b.displayName);
        return byName !== 0 ? byName : String(a.userId).localeCompare(String(b.userId));
      });

    let previousPoints = null;
    let previousRank = 0;
    const withRanks = ranked.map((entry, index) => {
      if (entry.points !== previousPoints) {
        previousRank = index + 1;
        previousPoints = entry.points;
      }
      return { ...entry, rank: previousRank };
    });

    const own = withRanks.find((entry) => entry.userId === user.id) ?? null;
    return {
      items: withRanks.slice(0, LEADERBOARD_MAX_ROWS).map((entry) => ({
        ...entry,
        isMe: entry.userId === user.id
      })),
      class: { id: classroom.id, title: classroom.title },
      period: {
        days,
        from: new Date(fromMs).toISOString(),
        to: new Date(nowMs).toISOString()
      },
      me: {
        rank: own?.rank ?? null,
        points: own?.points ?? 0,
        practiceCount: own?.practiceCount ?? 0,
        optedIn: Boolean(user.leaderboardOptIn)
      },
      notice: 'Practice points are a fixed activity credit for each eligible set you practice on a given day, with up to 10 set-days counted per period. Repeating the same set on the same day adds nothing. Points are not grades and do not rank accuracy. Only classmates who opt in appear.'
    };
  });
}

// -------------------------------------------------------------------- export

export function registerSocial(router) {
  registerPeerRoutes(router);
  registerMessageRoutes(router);
  registerReportRoutes(router);
  registerLeaderboardRoutes(router);
}
