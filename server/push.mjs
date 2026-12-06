/**
 * Optional Web Push delivery for the StuddyBuddy community server.
 *
 * This module deliberately does not create a second delivery model. It reuses
 * homework.mjs's permission-aware due-tomorrow query for homework digests and
 * sends only generic lockscreen text. Configuration is optional: with no VAPID
 * keys every route reports `configured: false`, enrollment is refused and the
 * worker is a no-op. No delivery is ever simulated.
 *
 * Security properties enforced here:
 * - Enrollment is authenticated and CSRF-protected by core.mjs. A subscription
 *   is bound to the user AND the hashed active session id, so logout, session
 *   rotation or expiry stops delivery even if the endpoint row survives.
 * - Only HTTPS endpoints on three exact first-party push-service hostnames are
 *   accepted. Userinfo, non-443 ports, fragments, local/private hosts and
 *   malformed subscription keys are rejected before storage.
 * - Endpoint rows and keys are never returned by an API and never logged.
 * - At most five devices are stored per user. Delivery claims and old rows are
 *   pruned.
 * - Sends are claimed durably per device and America/New_York calendar day
 *   before any network call. A crash, timeout or ambiguous result can lose one
 *   day's digest but cannot cause a blind duplicate retry.
 * - A 403/410 response from a push service removes that device immediately.
 */
import { createECDH, createHash } from 'node:crypto';
import { isIP } from 'node:net';

import { sendNotification as webPushSendNotification } from 'web-push';

import { fail, id, now, str } from './utils.mjs';
import {
  SCHOOL_TIMEZONE,
  addDays,
  dueTomorrowEntries,
  overdueAttentionEntries,
  schoolDate
} from './homework.mjs';

export const PUSH_TIMEZONE = SCHOOL_TIMEZONE;
export const PUSH_DEFAULT_TIME = '19:00';
export const PUSH_EARLIEST_TIME = '07:00';
export const PUSH_LATEST_TIME = '21:00';
export const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 5;
export const PUSH_DIGEST_WINDOW_MINUTES = 30;
export const DEFAULT_PUSH_SEND_TIMEOUT_MS = 10_000;
export const DEFAULT_PUSH_INTERVAL_MS = 60_000;
export const DEFAULT_MAX_EXTRA_HELP_SENDS_PER_TICK = 20;
export const MAX_EXTRA_HELP_USERS_PER_TICK = 100;
export const EXTRA_HELP_KINDS = new Set(['published', 'changed', 'cancelled', 'rsvp', 'reminder']);

const EXTRA_HELP_ROLES = new Set(['student', 'teacher']);
const DAY_MS = 24 * 60 * 60 * 1000;

const ALLOWED_ENDPOINT_HOSTS = new Set([
  'web.push.apple.com',
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com'
]);
const MAX_ENDPOINT_LENGTH = 2048;
const MAX_QUERY_LENGTH = 1024;
const DELIVERY_RETENTION_DAYS = 30;
const EXTRA_HELP_CLAIM_RETENTION_DAYS = 7;
const EXTRA_HELP_CLAIM_GRACE_MS = DAY_MS;
const DIGEST_TTL_SECONDS = 3600;
const PUBLIC_KEY_PATTERN = /^[A-Za-z0-9_-]{87}$/;
const PRIVATE_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const P256DH_PATTERN = /^[A-Za-z0-9_-]{87}$/;
const AUTH_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

const CONFIGURED_NOTICE =
  'Push notifications are configured on this server. Delivery requires the server push worker to be running and still depends on browser permission, the device being online and the push service; a notification can be delayed or dropped.';
const UNCONFIGURED_NOTICE =
  'Push notifications are not configured on this server. In-app reminders still work, but no notification can be delivered until the operator sets VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT.';

// ------------------------------------------------------------------ config

const VAPID_OPTION_NAMES = [
  'publicKey', 'vapidPublicKey', 'VAPID_PUBLIC_KEY',
  'privateKey', 'vapidPrivateKey', 'VAPID_PRIVATE_KEY',
  'subject', 'vapidSubject', 'VAPID_SUBJECT'
];

function picked(options, names) {
  for (const name of names) {
    if (Object.hasOwn(options, name)) return options[name];
  }
  return undefined;
}

function vapidInput(options) {
  const hasVapidOptions = ['vapidDetails', 'vapid', ...VAPID_OPTION_NAMES]
    .some((key) => Object.hasOwn(options, key));
  if (!hasVapidOptions) {
    return {
      publicKey: process.env.VAPID_PUBLIC_KEY,
      privateKey: process.env.VAPID_PRIVATE_KEY,
      subject: process.env.VAPID_SUBJECT
    };
  }
  if (Object.hasOwn(options, 'vapidDetails')) {
    const details = options.vapidDetails;
    return details && typeof details === 'object'
      ? { publicKey: details.publicKey, privateKey: details.privateKey, subject: details.subject }
      : {};
  }
  if (Object.hasOwn(options, 'vapid')) {
    const details = options.vapid;
    return details && typeof details === 'object'
      ? { publicKey: details.publicKey, privateKey: details.privateKey, subject: details.subject }
      : {};
  }
  return {
    publicKey: picked(options, ['publicKey', 'vapidPublicKey', 'VAPID_PUBLIC_KEY']),
    privateKey: picked(options, ['privateKey', 'vapidPrivateKey', 'VAPID_PRIVATE_KEY']),
    subject: picked(options, ['subject', 'vapidSubject', 'VAPID_SUBJECT'])
  };
}

function privateIpHost(hostname) {
  const host = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!isIP(host)) return false;
  if (host.includes(':')) {
    return host === '::1'
      || host === '::'
      || host.startsWith('fc')
      || host.startsWith('fd')
      || host.startsWith('fe80');
  }
  const parts = host.split('.').map(Number);
  if (parts.length !== 4) return true;
  return parts[0] === 10
    || parts[0] === 127
    || (parts[0] === 169 && parts[1] === 254)
    || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
    || (parts[0] === 192 && parts[1] === 168)
    || parts[0] === 0;
}

function localHost(hostname) {
  const host = String(hostname ?? '').toLowerCase().replace(/\.$/, '');
  return host === 'localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || privateIpHost(host);
}

function validSubject(subject) {
  if (typeof subject !== 'string' || !subject || subject.trim() !== subject) return false;
  let parsed;
  try { parsed = new URL(subject); } catch { return false; }
  if (parsed.protocol === 'mailto:') {
    if (parsed.search || parsed.hash) return false;
    let address;
    try { address = decodeURIComponent(parsed.pathname); } catch { return false; }
    return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address);
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password || parsed.hash) return false;
  if (parsed.port && parsed.port !== '443') return false;
  return Boolean(parsed.hostname) && !localHost(parsed.hostname);
}

function validVapidPair(publicKey, privateKey) {
  try {
    const curve = createECDH('prime256v1');
    curve.setPrivateKey(Buffer.from(privateKey, 'base64url'));
    const derived = curve.getPublicKey();
    return derived.length === 65
      && derived[0] === 0x04
      && derived.equals(Buffer.from(publicKey, 'base64url'));
  } catch {
    return false;
  }
}

/**
 * Resolve VAPID configuration. Supplying any VAPID option disables env
 * fallback entirely, so a deliberately incomplete option set cannot silently
 * mix with an unrelated deployment key.
 */
function resolveVapid(options = {}) {
  const input = vapidInput(options);
  const publicKey = typeof input.publicKey === 'string' ? input.publicKey : '';
  const privateKey = typeof input.privateKey === 'string' ? input.privateKey : '';
  const subject = typeof input.subject === 'string' ? input.subject : '';
  const configured = Boolean(
    PUBLIC_KEY_PATTERN.test(publicKey)
    && PRIVATE_KEY_PATTERN.test(privateKey)
    && validSubject(subject)
    && validVapidPair(publicKey, privateKey)
  );
  return {
    configured,
    publicKey: configured ? publicKey : null,
    privateKey: configured ? privateKey : null,
    subject: configured ? subject : null,
    notice: configured ? CONFIGURED_NOTICE : UNCONFIGURED_NOTICE
  };
}

function configView(config) {
  return {
    configured: config.configured,
    publicKey: config.publicKey,
    notice: config.notice
  };
}

// --------------------------------------------------------------- validation

function endpointError(message = 'A supported HTTPS push endpoint is required.') {
  return fail(400, message);
}

function validateEndpoint(value) {
  if (typeof value !== 'string' || !value) throw endpointError();
  if (value.length > MAX_ENDPOINT_LENGTH) throw endpointError();
  if (value.trim() !== value || /[\u0000-\u001f\u007f]/.test(value)) throw endpointError();
  let parsed;
  try { parsed = new URL(value); } catch { throw endpointError(); }
  if (parsed.protocol !== 'https:') throw endpointError();
  if (parsed.username || parsed.password) throw endpointError();
  if (parsed.hash) throw endpointError();
  if (parsed.port && parsed.port !== '443') throw endpointError();
  const hostname = parsed.hostname.toLowerCase();
  if (localHost(hostname) || !ALLOWED_ENDPOINT_HOSTS.has(hostname)) throw endpointError();
  if (parsed.pathname === '/' || parsed.pathname === '') throw endpointError();
  if (parsed.search.length > MAX_QUERY_LENGTH) throw endpointError();
  return parsed.href;
}

function validateKeys(keys) {
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) {
    throw fail(400, 'Push subscription keys are required.');
  }
  const p256dh = keys.p256dh;
  const auth = keys.auth;
  if (typeof p256dh !== 'string' || !P256DH_PATTERN.test(p256dh)) {
    throw fail(400, 'Push subscription p256dh key is invalid.');
  }
  if (typeof auth !== 'string' || !AUTH_PATTERN.test(auth)) {
    throw fail(400, 'Push subscription auth key is invalid.');
  }
  const publicBytes = Buffer.from(p256dh, 'base64url');
  const authBytes = Buffer.from(auth, 'base64url');
  if (publicBytes.length !== 65 || publicBytes[0] !== 0x04 || authBytes.length !== 16) {
    throw fail(400, 'Push subscription keys are invalid.');
  }
  return { p256dh, auth };
}

function endpointHash(endpoint) {
  return createHash('sha256').update(endpoint).digest('hex');
}

function sessionCookie(req) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== 'sd_session') continue;
    const raw = part.slice(index + 1).trim();
    try { return decodeURIComponent(raw); } catch { return raw; }
  }
  return null;
}

/**
 * core.mjs stores sessions under sha256(raw cookie), with userId and expiresAt.
 * Hashing here avoids changing core or exposing the raw token, and lets the
 * worker verify that the exact session which enrolled the device is still live.
 */
function sessionIdFor(req) {
  const token = sessionCookie(req);
  if (!token) return null;
  return createHash('sha256').update(token).digest('hex');
}

function requireEnrollmentSession(store, req, user) {
  const sessionId = sessionIdFor(req);
  const session = sessionId ? store.get('sessions', sessionId) : null;
  if (
    !session
    || session.userId !== user.id
    || !Number.isFinite(Date.parse(session.expiresAt))
    || Date.parse(session.expiresAt) <= Date.now()
  ) {
    throw fail(401, 'Sign in required.');
  }
  return sessionId;
}

// -------------------------------------------------------------- preferences

function defaultPreferences(userId) {
  return {
    enabled: false,
    homework: false,
    overdue: false,
    study: false,
    extraHelp: false,
    time: PUSH_DEFAULT_TIME,
    timezone: PUSH_TIMEZONE,
    updatedAt: null,
    id: userId,
    userId
  };
}

function preferencesFor(store, userId) {
  const stored = store.get('pushPreferences', userId);
  if (!stored) return defaultPreferences(userId);
  const defaults = defaultPreferences(userId);
  const merged = { ...defaults, ...stored };
  // Stored rows can predate a validation change; views and the worker must
  // never trust them blindly.
  if (!TIME_PATTERN.test(String(merged.time)) || merged.time < PUSH_EARLIEST_TIME || merged.time > PUSH_LATEST_TIME) {
    merged.time = defaults.time;
  }
  if (merged.timezone !== PUSH_TIMEZONE) merged.timezone = PUSH_TIMEZONE;
  merged.extraHelp = merged.extraHelp === true;
  return merged;
}

function preferencesView(preferences) {
  return {
    enabled: Boolean(preferences.enabled),
    homework: Boolean(preferences.homework),
    overdue: Boolean(preferences.overdue),
    study: Boolean(preferences.study),
    extraHelp: Boolean(preferences.extraHelp),
    time: preferences.time,
    timezone: preferences.timezone
  };
}

// -------------------------------------------------------------- attention

const OVERDUE_LABEL = 'Needs checking';
const OVERDUE_NOTICE =
  'In-app work past its due date with no submission recorded here. This is not a verified missing-schoolwork report.';
const ATTENTION_NOTICE =
  'Counts use in-app records only. No inference is made from app activity, and a missing in-app submission is not proof of missing schoolwork.';

function attentionItem(store, entry, status) {
  const { homework, child = null, student = null } = entry;
  const classroom = entry.classroom
    ?? (homework.classId ? store.get('classes', homework.classId) : null);
  return {
    homeworkId: homework.id,
    kind: homework.kind,
    source: homework.source,
    title: homework.title,
    subject: homework.subject ?? '',
    dueDate: homework.dueDate,
    dueTime: homework.dueTime ?? null,
    dueStatus: status,
    classId: homework.classId ?? null,
    className: classroom?.title ?? null,
    childId: child?.id ?? null,
    childName: child?.displayName ?? null,
    studentId: student?.id ?? null,
    studentName: student?.displayName ?? null,
    status: status === 'overdue' ? 'needs_checking' : 'due_tomorrow'
  };
}

/**
 * Authenticated, role-scoped details behind the generic lockscreen digest.
 * Lock-screen payloads never carry these counts, names, class or assignment
 * text. Only this logged-in response does.
 */
function attentionView(store, user, { today = schoolDate() } = {}) {
  const overdue = overdueAttentionEntries(store, user, { today });
  const dueTomorrow = dueTomorrowEntries(store, user, { today });
  const overdueItems = overdue.map((entry) => attentionItem(store, entry, 'overdue'));
  const dueItems = dueTomorrow.map((entry) => attentionItem(store, entry, 'tomorrow'));
  dueItems.sort((a, b) => (
    String(a.dueDate).localeCompare(String(b.dueDate))
    || String(a.title).localeCompare(String(b.title))
    || String(a.homeworkId).localeCompare(String(b.homeworkId))
  ));
  return {
    item: {
      date: today,
      tomorrow: addDays(today, 1),
      timezone: PUSH_TIMEZONE,
      overdue: {
        count: overdueItems.length,
        label: OVERDUE_LABEL,
        notice: OVERDUE_NOTICE,
        items: overdueItems
      },
      dueTomorrow: {
        count: dueItems.length,
        label: 'Due tomorrow',
        items: dueItems
      },
      total: overdueItems.length + dueItems.length,
      notice: ATTENTION_NOTICE
    }
  };
}

// --------------------------------------------------------------- datastore

function removeSubscription(store, subscription) {
  for (const delivery of store.list('pushDeliveries')) {
    if (delivery.subscriptionId === subscription.id) {
      store.delete('pushDeliveries', delivery.id);
    }
  }
  store.delete('pushSubscriptions', subscription.id);
}

function pruneDeliveries(store, localDate, at = new Date()) {
  const cutoff = addDays(localDate, -DELIVERY_RETENTION_DAYS);
  const extraCutoff = addDays(localDate, -EXTRA_HELP_CLAIM_RETENTION_DAYS);
  const extraExpiryCutoff = at.getTime() - EXTRA_HELP_CLAIM_GRACE_MS;
  for (const delivery of store.list('pushDeliveries')) {
    const orphaned = !store.get('pushSubscriptions', delivery.subscriptionId);
    let expired;
    if (delivery.channel === 'extra-help') {
      const expiresAt = Date.parse(delivery.expiresAt);
      expired = Number.isFinite(expiresAt)
        ? expiresAt < extraExpiryCutoff
        : typeof delivery.date !== 'string' || delivery.date < extraCutoff;
    } else {
      expired = typeof delivery.date !== 'string' || delivery.date < cutoff;
    }
    if (expired || orphaned) store.delete('pushDeliveries', delivery.id);
  }
}

// ------------------------------------------------------------------ routes

/**
 * Read-only capability view for composition code. It reuses the exact VAPID
 * validation used by the routes and worker; it never returns the private key.
 */
export function pushConfiguration(options = {}) {
  return configView(resolveVapid(options));
}

/**
 * Register the Web Push API on an existing core router.
 *
 * Options: `publicKey`, `privateKey`, `subject` (or web-push-style
 * `vapidDetails` / `vapid`). Supplying any VAPID option disables env fallback.
 */
export function registerPush(router, options = {}) {
  if (!router || typeof router.get !== 'function' || typeof router.public?.get !== 'function') {
    throw new Error('registerPush needs the core router.');
  }
  if (!options || typeof options !== 'object') throw new Error('Push options must be an object.');

  router.public.get('/api/push/config', () => configView(resolveVapid(options)));

  router.get('/api/push/preferences', ({ store, user }) => ({
    item: preferencesView(preferencesFor(store, user.id))
  }));

  router.get('/api/push/attention', ({ store, user }) => attentionView(store, user));

  router.patch('/api/push/preferences', ({ store, user, body }) => {
    const patch = {};
    let changed = false;
    for (const key of ['enabled', 'homework', 'overdue', 'study', 'extraHelp']) {
      if (!Object.hasOwn(body ?? {}, key)) continue;
      if (typeof body[key] !== 'boolean') throw fail(400, `${key} must be true or false.`);
      patch[key] = body[key];
      changed = true;
    }
    if (patch.extraHelp === true && !EXTRA_HELP_ROLES.has(user.role)) {
      throw fail(400, 'Extra help reminders are only available to student and teacher accounts.');
    }
    if (Object.hasOwn(body ?? {}, 'time')) {
      const value = str(body.time, 5);
      if (!TIME_PATTERN.test(value) || value < PUSH_EARLIEST_TIME || value > PUSH_LATEST_TIME) {
        throw fail(400, 'Push reminder time must be HH:mm between 07:00 and 21:00.');
      }
      patch.time = value;
      changed = true;
    }
    if (Object.hasOwn(body ?? {}, 'timezone')) {
      if (body.timezone !== PUSH_TIMEZONE) {
        throw fail(400, `Push reminder timezone must be ${PUSH_TIMEZONE}.`);
      }
      patch.timezone = PUSH_TIMEZONE;
      changed = true;
    }
    if (!changed) throw fail(400, 'No supported push preference was provided.');

    const existing = preferencesFor(store, user.id);
    const stamp = now();
    const updated = {
      ...existing,
      ...patch,
      id: user.id,
      userId: user.id,
      updatedAt: stamp,
      createdAt: existing.createdAt ?? stamp
    };
    store.put('pushPreferences', updated);
    return { item: preferencesView(updated) };
  });

  router.post('/api/push/subscriptions', ({ store, user, body, req }) => {
    const config = resolveVapid(options);
    if (!config.configured) throw fail(409, 'Push notifications are not configured on this server.');

    const endpoint = validateEndpoint(body?.endpoint);
    const keys = validateKeys(body?.keys);
    const sessionId = requireEnrollmentSession(store, req, user);
    const hash = endpointHash(endpoint);
    const stamp = now();

    return store.tx(() => {
      const existing = store.list('pushSubscriptions').find((row) => row.endpointHash === hash);
      const current = store.list('pushSubscriptions').filter((row) => row.userId === user.id);

      if (existing && existing.userId !== user.id) {
        // Another account already owns this browser endpoint. Do not let a
        // re-enrollment inherit its alerts or its per-day delivery claims.
        if (current.length >= MAX_PUSH_SUBSCRIPTIONS_PER_USER) {
          throw fail(409, 'Too many devices are registered. Remove one first.');
        }
        removeSubscription(store, existing);
        const record = {
          id: id(),
          endpoint,
          endpointHash: hash,
          keys,
          userId: user.id,
          sessionId,
          createdAt: stamp,
          updatedAt: stamp
        };
        store.put('pushSubscriptions', record);
        return { ok: true };
      }

      if (existing) {
        store.put('pushSubscriptions', {
          ...existing,
          endpoint,
          keys,
          userId: user.id,
          sessionId,
          updatedAt: stamp
        });
        return { ok: true };
      }

      if (current.length >= MAX_PUSH_SUBSCRIPTIONS_PER_USER) {
        throw fail(409, 'Too many devices are registered. Remove one first.');
      }
      const record = {
        id: id(),
        endpoint,
        endpointHash: hash,
        keys,
        userId: user.id,
        sessionId,
        createdAt: stamp,
        updatedAt: stamp
      };
      store.put('pushSubscriptions', record);
      return { ok: true };
    });
  });

  router.delete('/api/push/subscriptions', ({ store, user, body }) => {
    const endpoint = validateEndpoint(str(body?.endpoint, MAX_ENDPOINT_LENGTH));
    const hash = endpointHash(endpoint);
    store.tx(() => {
      for (const row of store.list('pushSubscriptions')) {
        if (row.endpointHash === hash && row.userId === user.id) {
          removeSubscription(store, row);
        }
      }
    });
    // Never reveal whether an endpoint belongs to somebody else.
    return { ok: true };
  });
}

// -------------------------------------------------------------- extra help

/**
 * The extra-help domain module is owned by a sibling feature. It may not exist
 * in every checkout, so the worker resolves it lazily and treats a missing or
 * broken module exactly like "no eligible notices": in-app notices still work,
 * and no provider is contacted. Tests inject `extraHelpNotifications` instead.
 */
let realExtraHelpSourcePromise = null;
function loadRealExtraHelpSource() {
  if (!realExtraHelpSourcePromise) {
    realExtraHelpSourcePromise = import('./extra-help.mjs')
      .then((module) => (
        typeof module.extraHelpNotifications === 'function'
          ? module.extraHelpNotifications
          : null
      ))
      .catch(() => null);
  }
  return realExtraHelpSourcePromise;
}

function resolveExtraHelpSource(options) {
  if (Object.hasOwn(options, 'extraHelpNotifications')) {
    const source = options.extraHelpNotifications;
    if (source === null || source === false) return null;
    if (typeof source !== 'function') {
      throw new Error('extraHelpNotifications must be a function.');
    }
    return source;
  }
  return async (store, user, at) => {
    const source = await loadRealExtraHelpSource();
    if (!source) return [];
    return source(store, user, at);
  };
}

async function readExtraHelpNotices(source, store, user, at) {
  if (!source) return [];
  const result = await source(store, user, at);
  return Array.isArray(result) ? result : [];
}

function validNoticeTime(value, at) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed <= at.getTime();
}

function eligibleExtraHelpNotice(notice, at) {
  if (!notice || typeof notice !== 'object') return false;
  if (typeof notice.id !== 'string' || !notice.id || notice.id.length > 256) return false;
  if (!EXTRA_HELP_KINDS.has(notice.kind)) return false;
  const expiresAt = Date.parse(notice.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= at.getTime()) return false;
  if (typeof notice.createdAt !== 'string' || !validNoticeTime(notice.createdAt, at)) return false;
  return true;
}

function uniqueEligibleExtraHelpNotices(notices, at) {
  const seen = new Set();
  const eligible = [];
  for (const notice of notices) {
    if (!eligibleExtraHelpNotice(notice, at)) continue;
    if (seen.has(notice.id)) continue;
    seen.add(notice.id);
    eligible.push(notice);
  }
  return eligible;
}

function extraHelpPreferenceEligible(store, userId) {
  const user = store.get('users', userId);
  if (!user || !EXTRA_HELP_ROLES.has(user.role)) return false;
  const preference = store.get('pushPreferences', userId);
  return preference?.enabled === true && preference.extraHelp === true;
}

function extraHelpClaimId(subscriptionId, noticeId) {
  const digest = createHash('sha256')
    .update(`${subscriptionId}\u0000${noticeId}`)
    .digest('hex');
  return `extra-help:${digest}`;
}

function extraHelpTag(noticeId) {
  return `extra-help-${createHash('sha256').update(noticeId).digest('hex').slice(0, 24)}`;
}

function extraHelpPayload(notice, at) {
  return JSON.stringify({
    title: 'Extra help update',
    body: 'Open StuddyBuddy for details.',
    kind: 'extra-help',
    tag: extraHelpTag(notice.id),
    url: '/',
    timestamp: at.toISOString()
  });
}

function extraHelpTtlSeconds(expiresAt, at) {
  const remaining = Math.floor((Date.parse(expiresAt) - at.getTime()) / 1000);
  if (!Number.isFinite(remaining)) return 0;
  return Math.min(DIGEST_TTL_SECONDS, Math.max(0, remaining));
}

function inExtraHelpWindow(localMinutes) {
  return localMinutes >= minutesOf(PUSH_EARLIEST_TIME)
    && localMinutes <= minutesOf(PUSH_LATEST_TIME);
}

function boundedExtraHelpSends(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_MAX_EXTRA_HELP_SENDS_PER_TICK;
  return Math.min(50, Math.max(1, Math.floor(numeric)));
}

// ------------------------------------------------------------------ worker

function localClock(date) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: PUSH_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  });
  const parts = Object.fromEntries(formatter.formatToParts(date).map((part) => [part.type, part.value]));
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  return { time: `${parts.hour}:${parts.minute}`, minutes: hour * 60 + minute };
}

function minutesOf(time) {
  const [hour, minute] = String(time).split(':').map(Number);
  return hour * 60 + minute;
}

function inDigestWindow(time, localMinutes) {
  const start = minutesOf(time);
  return Number.isFinite(start)
    && localMinutes >= start
    && localMinutes < start + PUSH_DIGEST_WINDOW_MINUTES;
}

function digestBody(homeworkCount, overdueCount) {
  if (homeworkCount > 0 || overdueCount > 0) {
    return overdueCount > 0
      ? 'A homework reminder is ready. Open StuddyBuddy to see what needs checking.'
      : 'A homework reminder is ready. Open StuddyBuddy to see what is due.';
  }
  return 'A little study time today can help. Open StuddyBuddy when you are ready.';
}

function digestPayload(body, localDate, at, homeworkCount, overdueCount) {
  return JSON.stringify({
    title: 'StuddyBuddy',
    kind: homeworkCount > 0 || overdueCount > 0 ? 'homework' : 'study',
    body,
    tag: `study-digest-${localDate}`,
    url: '/',
    date: localDate,
    timestamp: at.toISOString()
  });
}

function boundedTimeout(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_PUSH_SEND_TIMEOUT_MS;
  return Math.min(30_000, Math.max(10, Math.floor(numeric)));
}

function boundedInterval(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return DEFAULT_PUSH_INTERVAL_MS;
  return numeric === 0 ? 0 : Math.max(1000, Math.floor(numeric));
}

function boundedStopTimeout(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 15_000;
  return Math.min(30_000, Math.max(10, Math.floor(numeric)));
}

function withTimeout(promise, milliseconds) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error('Push send timed out.'), {
        ambiguous: true,
        code: 'ETIMEDOUT'
      }));
    }, milliseconds);
    timer.unref?.();
  });
  return Promise.race([Promise.resolve(promise), timeout])
    .finally(() => clearTimeout(timer));
}

function activeSession(store, subscription, at) {
  if (
    !subscription
    || typeof subscription.sessionId !== 'string'
    || typeof subscription.userId !== 'string'
  ) return false;
  const session = store.get('sessions', subscription.sessionId);
  return Boolean(
    session
    && session.userId === subscription.userId
    && Number.isFinite(Date.parse(session.expiresAt))
    && Date.parse(session.expiresAt) > at.getTime()
  );
}

/**
 * Start the daily digest worker. Returns a stop function with `runOnce()` and
 * `status()` helpers for operations and deterministic tests.
 *
 * Options: VAPID options above, `sendNotification(subscription, payload,
 * options)` to inject a synthetic transport, `now()`, `intervalMs`
 * (0 disables the timer), `runOnStart`, `sendTimeoutMs`, `logger`.
 */
export function startPushWorker(store, options = {}) {
  if (!store || typeof store.list !== 'function' || typeof store.put !== 'function') {
    throw new Error('startPushWorker needs the community store.');
  }
  if (!options || typeof options !== 'object') throw new Error('Push worker options must be an object.');

  const config = resolveVapid(options);
  const transport = options.sendNotification
    ?? options.transport
    ?? webPushSendNotification;
  if (typeof transport !== 'function') throw new Error('Push transport must be a function.');
  const extraHelpSource = resolveExtraHelpSource(options);
  const maxExtraHelpSends = boundedExtraHelpSends(options.maxExtraHelpSendsPerTick);
  const clock = typeof options.now === 'function'
    ? options.now
    : options.now instanceof Date
      ? () => new Date(options.now)
      : () => new Date();
  const timeoutMs = boundedTimeout(options.sendTimeoutMs);
  const stopTimeoutMs = boundedStopTimeout(options.stopTimeoutMs);
  const intervalMs = boundedInterval(options.intervalMs ?? DEFAULT_PUSH_INTERVAL_MS);
  const logger = options.logger ?? console;
  const warn = (message) => {
    try { logger.warn?.(message); } catch { /* logging must not break delivery */ }
  };

  let stopped = false;
  let running = null;
  let timer = null;
  let last = {
    configured: config.configured,
    date: null,
    sent: 0,
    failed: 0,
    removed: 0,
    skipped: 0,
    extraHelp: { users: 0, sent: 0, failed: 0, removed: 0, skipped: 0 }
  };

  async function runExtraHelpDelivery({ at, localDate, localMinutes, summary }) {
    if (!inExtraHelpWindow(localMinutes)) return;
    const preferences = store.list('pushPreferences')
      .filter((entry) => (
        entry
        && entry.enabled === true
        && entry.extraHelp === true
        && typeof entry.userId === 'string'
      ));
    let attempts = 0;
    let users = 0;

    for (const preference of preferences) {
      if (attempts >= maxExtraHelpSends) break;
      if (users >= MAX_EXTRA_HELP_USERS_PER_TICK) break;
      users += 1;

      const user = store.get('users', preference.userId);
      if (!user || !EXTRA_HELP_ROLES.has(user.role)) {
        summary.extraHelp.skipped += 1;
        continue;
      }
      summary.extraHelp.users += 1;

      const subscriptions = store.list('pushSubscriptions')
        .filter((row) => row && row.userId === user.id);
      if (!subscriptions.length) continue;

      let notices;
      try {
        notices = uniqueEligibleExtraHelpNotices(
          await readExtraHelpNotices(extraHelpSource, store, user, at),
          at
        );
      } catch {
        // A permission or domain error must not become a delivery claim. The
        // in-app notices endpoint is unaffected; try again on a later tick.
        summary.extraHelp.skipped += 1;
        warn('[push] Extra-help notice check failed; no extra-help alert was sent.');
        continue;
      }
      if (!notices.length) continue;

      for (const notice of notices) {
        if (attempts >= maxExtraHelpSends) break;
        if (!extraHelpPreferenceEligible(store, user.id)) break;

        for (const subscription of subscriptions) {
          if (attempts >= maxExtraHelpSends) break;
          if (!extraHelpPreferenceEligible(store, user.id)) break;

          let endpoint;
          let keys;
          try {
            endpoint = validateEndpoint(subscription.endpoint);
            keys = validateKeys(subscription.keys);
          } catch {
            removeSubscription(store, subscription);
            summary.removed += 1;
            summary.extraHelp.removed += 1;
            warn('[push] Removed an invalid stored push subscription.');
            continue;
          }
          if (!activeSession(store, subscription, at)) {
            summary.extraHelp.skipped += 1;
            continue;
          }

          const claimId = extraHelpClaimId(subscription.id, notice.id);
          if (store.get('pushDeliveries', claimId)) {
            summary.extraHelp.skipped += 1;
            continue;
          }

          // Eligibility is re-read from the domain source immediately before
          // the network call. A cancelled session, an expired reminder, a
          // revoked membership or a rescheduled version disappears here.
          let currentNotice;
          try {
            const current = uniqueEligibleExtraHelpNotices(
              await readExtraHelpNotices(extraHelpSource, store, user, at),
              at
            );
            currentNotice = current.find((entry) => entry.id === notice.id);
          } catch {
            summary.extraHelp.skipped += 1;
            warn('[push] Extra-help notice recheck failed; no alert was sent.');
            break;
          }
          if (!currentNotice) {
            summary.extraHelp.skipped += 1;
            break;
          }
          if (!extraHelpPreferenceEligible(store, user.id)) break;
          if (!activeSession(store, subscription, at)) {
            summary.extraHelp.skipped += 1;
            continue;
          }

          const payload = extraHelpPayload(currentNotice, at);
          const stamp = new Date().toISOString();
          const noticeHash = createHash('sha256')
            .update(currentNotice.id)
            .digest('hex');
          const claim = {
            id: claimId,
            subscriptionId: subscription.id,
            userId: user.id,
            channel: 'extra-help',
            noticeHash,
            date: localDate,
            expiresAt: currentNotice.expiresAt,
            status: 'sending',
            createdAt: stamp
          };
          // Durable device + notice claim before the network call. A crash,
          // timeout or ambiguous result can lose this notice but can never
          // cause a blind duplicate retry.
          store.put('pushDeliveries', claim);
          attempts += 1;

          try {
            const sending = transport(
              { endpoint, keys },
              payload,
              {
                vapidDetails: {
                  subject: config.subject,
                  publicKey: config.publicKey,
                  privateKey: config.privateKey
                },
                timeout: timeoutMs,
                TTL: extraHelpTtlSeconds(currentNotice.expiresAt, at),
                urgency: 'normal',
                topic: `extra-help-${noticeHash.slice(0, 16)}`
              }
            );
            const result = await withTimeout(sending, timeoutMs);
            if (
              result
              && Number.isInteger(result.statusCode)
              && (result.statusCode < 200 || result.statusCode > 299)
            ) {
              throw Object.assign(new Error('Push service rejected the request.'), {
                statusCode: result.statusCode
              });
            }
            store.put('pushDeliveries', {
              ...claim,
              status: 'sent',
              completedAt: new Date().toISOString()
            });
            summary.sent += 1;
            summary.extraHelp.sent += 1;
          } catch (error) {
            const statusCode = Number(error?.statusCode);
            if (statusCode === 403 || statusCode === 410) {
              removeSubscription(store, subscription);
              summary.removed += 1;
              summary.extraHelp.removed += 1;
              warn(`[push] Push service rejected a subscription (${statusCode}); removed it.`);
              continue;
            }
            store.put('pushDeliveries', {
              ...claim,
              status: error?.ambiguous ? 'failed-ambiguous' : 'failed',
              failedAt: new Date().toISOString(),
              ...(Number.isInteger(statusCode) ? { statusCode } : {})
            });
            summary.failed += 1;
            summary.extraHelp.failed += 1;
            warn('[push] Extra-help push delivery failed; no immediate retry.');
          }
        }
      }
    }
  }

  async function tick() {
    if (!config.configured) {
      last = {
        configured: false,
        date: null,
        sent: 0,
        failed: 0,
        removed: 0,
        skipped: 0,
        extraHelp: { users: 0, sent: 0, failed: 0, removed: 0, skipped: 0 }
      };
      return { ...last };
    }
    if (stopped) return { ...last };
    if (running) return running;

    running = (async () => {
      let at = clock();
      if (!(at instanceof Date) || !Number.isFinite(at.getTime())) at = new Date();
      const localDate = schoolDate(at);
      const localMinutes = localClock(at).minutes;
      const summary = {
        configured: true,
        date: localDate,
        sent: 0,
        failed: 0,
        removed: 0,
        skipped: 0,
        extraHelp: { users: 0, sent: 0, failed: 0, removed: 0, skipped: 0 }
      };

      const preferences = store.list('pushPreferences')
        .filter((entry) => entry && entry.enabled === true && typeof entry.userId === 'string');

      for (const preference of preferences) {
        const user = store.get('users', preference.userId);
        if (!user) continue;
        if (!inDigestWindow(preference.time, localMinutes)) {
          summary.skipped += 1;
          continue;
        }

        let homeworkCount = 0;
        if (preference.homework === true) {
          try {
            homeworkCount = dueTomorrowEntries(store, user, { today: localDate }).length;
          } catch {
            // A corrupt permission row must not crash the whole daily run.
            // Keep other channels independent: no homework count is claimed.
            warn('[push] Homework permission check failed; no homework digest was sent.');
            homeworkCount = 0;
          }
        }
        let overdueCount = 0;
        if (preference.overdue === true) {
          try {
            overdueCount = overdueAttentionEntries(store, user, { today: localDate }).length;
          } catch {
            // Same principle: attention data is scoped and optional; a corrupt
            // row must not become a false missing-work claim or block study.
            warn('[push] Overdue attention check failed; no overdue digest was sent.');
            overdueCount = 0;
          }
        }
        const study = preference.study === true;
        if (homeworkCount === 0 && overdueCount === 0 && !study) {
          summary.skipped += 1;
          continue;
        }

        const body = digestBody(homeworkCount, overdueCount);
        const payload = digestPayload(body, localDate, at, homeworkCount, overdueCount);
        const subscriptions = store.list('pushSubscriptions')
          .filter((row) => row && row.userId === user.id);

        for (const subscription of subscriptions) {
          if (!activeSession(store, subscription, at)) {
            summary.skipped += 1;
            continue;
          }

          let endpoint;
          let keys;
          try {
            endpoint = validateEndpoint(subscription.endpoint);
            keys = validateKeys(subscription.keys);
          } catch {
            // A tampered/invalid row must never become an SSRF request. Drop it
            // without logging the endpoint or key material.
            removeSubscription(store, subscription);
            summary.removed += 1;
            warn('[push] Removed an invalid stored push subscription.');
            continue;
          }

          const claimId = `${subscription.id}:${localDate}`;
          if (store.get('pushDeliveries', claimId)) {
            summary.skipped += 1;
            continue;
          }
          const stamp = new Date().toISOString();
          const claim = {
            id: claimId,
            subscriptionId: subscription.id,
            userId: user.id,
            date: localDate,
            status: 'sending',
            createdAt: stamp
          };
          // Durable claim before the network call. A process crash after this
          // point suppresses a duplicate rather than risking a double alert.
          store.put('pushDeliveries', claim);

          let result;
          try {
            const sending = transport(
              { endpoint, keys },
              payload,
              {
                vapidDetails: {
                  subject: config.subject,
                  publicKey: config.publicKey,
                  privateKey: config.privateKey
                },
                timeout: timeoutMs,
                TTL: DIGEST_TTL_SECONDS,
                urgency: 'normal',
                topic: `digest-${localDate.replace(/-/g, '')}`
              }
            );
            result = await withTimeout(sending, timeoutMs);
            if (
              result
              && Number.isInteger(result.statusCode)
              && (result.statusCode < 200 || result.statusCode > 299)
            ) {
              throw Object.assign(new Error('Push service rejected the request.'), {
                statusCode: result.statusCode
              });
            }
            store.put('pushDeliveries', {
              ...claim,
              status: 'sent',
              completedAt: new Date().toISOString()
            });
            summary.sent += 1;
          } catch (error) {
            const statusCode = Number(error?.statusCode);
            if (statusCode === 403 || statusCode === 410) {
              // The browser unsubscribed or the push service invalidated the
              // endpoint. Remove the device and its private rows immediately.
              removeSubscription(store, subscription);
              summary.removed += 1;
              warn(`[push] Push service rejected a subscription (${statusCode}); removed it.`);
              continue;
            }
            store.put('pushDeliveries', {
              ...claim,
              status: error?.ambiguous ? 'failed-ambiguous' : 'failed',
              failedAt: new Date().toISOString(),
              ...(Number.isInteger(statusCode) ? { statusCode } : {})
            });
            summary.failed += 1;
            warn(
              Number.isInteger(statusCode)
                ? `[push] Push delivery failed (${statusCode}); no same-day retry.`
                : '[push] Push delivery failed; no same-day retry.'
            );
          }
        }
      }

      await runExtraHelpDelivery({ at, localDate, localMinutes, summary });

      pruneDeliveries(store, localDate, at);
      last = summary;
      return { ...summary };
    })().finally(() => { running = null; });

    return running;
  }

  /**
   * Bounded drain for the in-flight tick. SQLite is owned by the caller, so
   * shutdown must wait until this resolves before closing the store. A tick
   * that is already sending is allowed to finish; the timeout is only a
   * last-resort shutdown bound, not a second delivery model.
   */
  function drain() {
    const current = running;
    if (!current) return Promise.resolve({ ...last });
    return new Promise((resolvePromise) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolvePromise({ ...last });
      };
      const timer = setTimeout(finish, stopTimeoutMs);
      Promise.resolve(current).then(finish, finish);
    });
  }

  function stop() {
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    return drain();
  }
  stop.runOnce = tick;
  stop.drain = drain;
  stop.status = () => ({ ...last });

  const tickSafely = () => {
    tick().catch(() => warn('[push] Push worker tick failed.'));
  };
  if (intervalMs > 0) {
    timer = setInterval(tickSafely, intervalMs);
    timer.unref?.();
  }
  if (options.runOnStart !== false) tickSafely();

  return stop;
}
