/**
 * School administration workspace backend (approved design 15 v2):
 * community feature policies, school announcements and administrative change
 * history. Verified admins only for writes; policies are enforced server-side
 * by the social/study routes through policyAllows().
 */
import {requireVerified} from './access.mjs';
import {fail, id, now, str, oneOf, publicUser} from './utils.mjs';

export const POLICY_KEYS = Object.freeze(['peerMessaging', 'headToHead', 'setSharing']);
export const POLICY_LABELS = Object.freeze({
  peerMessaging: 'Peer messaging between accepted friends',
  headToHead: 'Head-to-head practice challenges',
  setSharing: 'Sharing personal study sets with friends'
});
const DEFAULTS = Object.freeze({peerMessaging: true, headToHead: true, setSharing: true});
const AUDIENCES = ['everyone', 'students', 'teachers', 'parents'];
const CAMPUS_SCOPES = ['all', 'rdhs', 'rdms'];
// Administrative actions visible in change history. Sign-in/security events
// (and their IPs) stay out of this view.
const HISTORY_ACTIONS = new Set(['admin_verify', 'policy_change', 'announcement_publish', 'announcement_remove']);

export function currentPolicies(store) {
  const row = store.get('schoolPolicies', 'current');
  const out = {...DEFAULTS};
  if (row) for (const key of POLICY_KEYS) if (typeof row[key] === 'boolean') out[key] = row[key];
  return out;
}

/** Throws 403 when a school has switched a community feature off. */
export function policyAllows(store, key) {
  if (!currentPolicies(store)[key]) throw fail(403, `${POLICY_LABELS[key]} is turned off by your school's administrators.`);
}

function record(store, action, actorId, detail, targetId = null) {
  store.put('audit', {id: id(), action, actorId, targetId, ip: null, detail, createdAt: now()});
}

function announcementView(store, a) {
  const author = store.get('users', a.authorId);
  return {id: a.id, title: a.title, body: a.body, audience: a.audience, campus: a.campus, createdAt: a.createdAt, removedAt: a.removedAt ?? null, author: author ? {id: author.id, displayName: author.displayName} : null};
}

function visibleTo(user, a) {
  if (a.removedAt) return false;
  if (a.campus !== 'all' && a.campus !== user.campus) return false;
  if (user.role === 'admin') return true;
  return a.audience === 'everyone' || a.audience === `${user.role}s`;
}

export function registerSchoolAdmin(router) {
  router.get('/api/policies', ({store}) => ({item: currentPolicies(store), labels: POLICY_LABELS}));

  router.get('/api/admin/policies', ({store, user}) => {
    requireVerified(user, ['admin']);
    const row = store.get('schoolPolicies', 'current');
    return {item: currentPolicies(store), labels: POLICY_LABELS, updatedAt: row?.updatedAt ?? null};
  });

  router.put('/api/admin/policies', ({store, user, body}) => store.tx(() => {
    requireVerified(user, ['admin']);
    if (!body || typeof body !== 'object') throw fail(400, 'Send the policy settings as an object.');
    const unknown = Object.keys(body).filter((k) => !POLICY_KEYS.includes(k) && k !== 'reason');
    if (unknown.length) throw fail(400, `Unknown policy: ${unknown[0]}.`);
    const before = currentPolicies(store);
    const after = {...before};
    for (const key of POLICY_KEYS) {
      if (body[key] === undefined) continue;
      if (typeof body[key] !== 'boolean') throw fail(400, `${key} must be true or false.`);
      after[key] = body[key];
    }
    const changes = POLICY_KEYS.filter((k) => before[k] !== after[k]).map((k) => ({key: k, label: POLICY_LABELS[k], from: before[k], to: after[k]}));
    if (!changes.length) throw fail(409, 'Nothing changed.');
    const reason = body.reason === undefined || body.reason === '' ? '' : str(body.reason, 300);
    store.put('schoolPolicies', {id: 'current', ...after, updatedAt: now(), updatedBy: user.id});
    record(store, 'policy_change', user.id, {changes, reason});
    return {item: after, changes};
  }));

  router.get('/api/announcements', ({store, user}) => ({
    items: store.list('schoolAnnouncements').filter((a) => visibleTo(user, a)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 10).map((a) => announcementView(store, a))
  }));

  router.get('/api/admin/announcements', ({store, user}) => {
    requireVerified(user, ['admin']);
    return {items: store.list('schoolAnnouncements').sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 100).map((a) => announcementView(store, a))};
  });

  router.post('/api/admin/announcements', ({store, user, body}) => {
    requireVerified(user, ['admin']);
    const item = {
      id: id(), authorId: user.id,
      title: str(body?.title, 120), body: str(body?.body, 2000),
      audience: oneOf(body?.audience ?? 'everyone', AUDIENCES),
      campus: oneOf(body?.campus ?? 'all', CAMPUS_SCOPES),
      createdAt: now(), removedAt: null
    };
    store.put('schoolAnnouncements', item);
    record(store, 'announcement_publish', user.id, {title: item.title, audience: item.audience, campus: item.campus}, item.id);
    return {item: announcementView(store, item)};
  });

  router.delete('/api/admin/announcements/:id', ({store, user, params}) => {
    requireVerified(user, ['admin']);
    const item = store.get('schoolAnnouncements', params.id);
    if (!item || item.removedAt) throw fail(404, 'Announcement not found.');
    const updated = {...item, removedAt: now(), removedBy: user.id};
    store.put('schoolAnnouncements', updated);
    record(store, 'announcement_remove', user.id, {title: item.title}, item.id);
    return {item: announcementView(store, updated)};
  });

  router.get('/api/admin/history', ({store, user}) => {
    requireVerified(user, ['admin']);
    const items = store.list('audit').filter((e) => HISTORY_ACTIONS.has(e.action)).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 100).map((e) => {
      const actor = e.actorId ? store.get('users', e.actorId) : null;
      const target = e.action === 'admin_verify' && e.targetId ? store.get('users', e.targetId) : null;
      return {id: e.id, action: e.action, createdAt: e.createdAt, actor: actor ? {id: actor.id, displayName: actor.displayName} : null, target: target ? publicUser(target) : null, detail: e.detail ?? null};
    });
    return {items, notice: 'Administrative changes only. Sign-in and security events are not listed here.'};
  });
}
