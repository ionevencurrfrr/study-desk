// Homework, family links and in-app reminders.
//
// Privacy model (enforced here, not in the UI):
// - Personal homework is visible only to its owner. A linked parent never sees
//   a child's personal planner, private notes or peer messages.
// - Verified teachers may create assignments for a class they own; students see
//   only assignments for classes where they are an approved member.
// - Student-marked done, a received text submission and teacher feedback are
//   separate fields and separate actions. None of them implies another.
// - Family links are requests until a verified administrator approves them.
//   Parents cannot claim a child, and revocation removes access immediately.
// - Parents may quiz a linked child only from published class sets, sets
//   explicitly shared with the child/parent, or their own sets. Draft keys are
//   never exposed.
// - Reminder preferences here drive the in-app due-tomorrow list only. The
//   optional Web Push digest lives in push.mjs and reuses dueTomorrowEntries()/
//   overdueAttentionEntries(); this module does not simulate external delivery.
// - Guided breakdowns come from fixed text rules and are labelled "not AI".

import { fail, id, now, str, oneOf, publicUser } from './utils.mjs';
import {
  classAccess,
  isApprovedStudent,
  isClassMember,
  linkedChild,
  requireVerified
} from './access.mjs';

export const SCHOOL_TIMEZONE = 'America/New_York';
const VIEWS = ['all', 'today', 'tomorrow', 'upcoming', 'overdue'];
const LINK_STATUSES = ['pending', 'approved', 'revoked'];
const MAX_PENDING_FAMILY_REQUESTS = 5;

const DELIVERY = Object.freeze({
  inApp: true,
  email: false,
  push: false,
  sms: false,
  available: false,
  note: 'In-app reminders only. Email, push and text delivery are not available without an approved provider.'
});

// ------------------------------------------------------------- date helpers

const schoolFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: SCHOOL_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

/** Calendar date in the school's timezone, as YYYY-MM-DD. */
export function schoolDate(date = new Date()) {
  const parts = Object.fromEntries(
    schoolFormatter.formatToParts(date).map((part) => [part.type, part.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function isValidDateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const stamp = new Date(Date.UTC(year, month - 1, day));
  return stamp.getUTCFullYear() === year
    && stamp.getUTCMonth() === month - 1
    && stamp.getUTCDate() === day;
}

/** Add calendar days without DST or local-time drift. */
export function addDays(dateOnly, days) {
  const [year, month, day] = String(dateOnly).split('-').map(Number);
  const stamp = new Date(Date.UTC(year, month - 1, day + days));
  return stamp.toISOString().slice(0, 10);
}

export function dueBucket(dueDate, today = schoolDate()) {
  if (dueDate < today) return 'overdue';
  if (dueDate === today) return 'today';
  if (dueDate === addDays(today, 1)) return 'tomorrow';
  return 'upcoming';
}

function dateOnly(value, required = true) {
  const text = str(value, 10, required);
  if (!text) return null;
  if (!isValidDateOnly(text)) throw fail(400, 'Due date must be a valid YYYY-MM-DD date.');
  return text;
}

function clock(value, required = false) {
  if (value === undefined || value === null || value === '') {
    if (required) throw fail(400, 'A due time is required.');
    return null;
  }
  const text = str(value, 5, true);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) throw fail(400, 'Due time must be HH:mm (24-hour).');
  return text;
}

function has(object, key) {
  return Object.prototype.hasOwnProperty.call(object ?? {}, key);
}

function optionalId(value) {
  if (value === undefined || value === null || value === '') return null;
  return str(value, 120, false) || null;
}

// -------------------------------------------------------------- record view

function stateFor(store, homeworkId, userId) {
  return store.get('homeworkStates', `${homeworkId}:${userId}`);
}

function feedbackView(store, state) {
  return (state?.feedback ?? []).map((entry) => {
    const teacher = store.get('users', entry.teacherId);
    return {
      id: entry.id,
      text: entry.text,
      teacherId: entry.teacherId,
      teacherName: teacher?.displayName ?? entry.teacherName ?? 'Teacher',
      createdAt: entry.createdAt
    };
  });
}

function canMarkDone(store, user, homework) {
  if (!user) return false;
  if (homework.kind === 'personal') return homework.ownerId === user.id;
  return user.role === 'student' && Boolean(user.verified) && isClassMember(store, user, homework.classId);
}

function canReview(user, homework) {
  return Boolean(
    user?.verified
    && homework.kind === 'class'
    && (user.role === 'admin' || (user.role === 'teacher' && homework.ownerId === user.id))
  );
}

function homeworkView(store, homework, user) {
  const classroom = homework.classId ? store.get('classes', homework.classId) : null;
  const state = stateFor(store, homework.id, user.id);
  const done = Boolean(state?.done);
  const submittedAt = state?.submittedAt ?? null;
  return {
    id: homework.id,
    kind: homework.kind,
    source: homework.source,
    title: homework.title,
    subject: homework.subject ?? '',
    instructions: homework.instructions ?? '',
    dueDate: homework.dueDate,
    dueTime: homework.dueTime ?? null,
    dueStatus: dueBucket(homework.dueDate),
    classId: homework.classId ?? null,
    className: classroom?.title ?? null,
    ownerId: homework.ownerId,
    createdAt: homework.createdAt,
    updatedAt: homework.updatedAt,
    done,
    doneAt: state?.doneAt ?? null,
    submitted: Boolean(submittedAt),
    submittedAt,
    submission: {
      received: Boolean(submittedAt),
      text: state?.submissionText ?? '',
      submittedAt,
      revision: state?.submissionRevision ?? 0
    },
    feedback: feedbackView(store, state),
    canMarkDone: canMarkDone(store, user, homework),
    canSubmit: Boolean(
      homework.kind === 'class'
      && user.role === 'student'
      && user.verified
      && isClassMember(store, user, homework.classId)
    ),
    canReview: canReview(user, homework),
    canEdit: homework.kind === 'personal'
      ? homework.ownerId === user.id
      : Boolean(user.verified && user.role === 'teacher' && homework.ownerId === user.id),
    canGuide: true
  };
}

function submissionView(store, homework, state) {
  const student = store.get('users', state.userId);
  return {
    homeworkId: homework.id,
    student: publicUser(student),
    done: Boolean(state.done),
    doneAt: state.doneAt ?? null,
    submitted: Boolean(state.submittedAt),
    submittedAt: state.submittedAt ?? null,
    text: state.submissionText ?? '',
    submission: {
      received: Boolean(state.submittedAt),
      text: state.submissionText ?? '',
      submittedAt: state.submittedAt ?? null,
      revision: state.submissionRevision ?? 0
    },
    revision: state.submissionRevision ?? 0,
    feedback: feedbackView(store, state)
  };
}

function parentHomeworkView(store, homework, child) {
  const classroom = store.get('classes', homework.classId);
  const state = stateFor(store, homework.id, child.id);
  return {
    id: homework.id,
    childId: child.id,
    title: homework.title,
    subject: homework.subject ?? '',
    instructions: homework.instructions ?? '',
    dueDate: homework.dueDate,
    dueTime: homework.dueTime ?? null,
    dueStatus: dueBucket(homework.dueDate),
    classId: homework.classId,
    className: classroom?.title ?? null,
    source: 'teacher',
    done: Boolean(state?.done),
    doneAt: state?.doneAt ?? null,
    submitted: Boolean(state?.submittedAt),
    submittedAt: state?.submittedAt ?? null,
    submissionText: state?.submissionText ?? '',
    feedback: feedbackView(store, state)
  };
}

// --------------------------------------------------------------- homework

function requireHomeworkView(store, user, homeworkId) {
  const homework = store.get('homework', homeworkId);
  if (!homework) throw fail(404, 'Homework not found.');
  if (homework.kind === 'personal') {
    if (homework.ownerId !== user.id) throw fail(404, 'Homework not found.');
    return { homework, classroom: null };
  }
  const classroom = store.get('classes', homework.classId);
  if (!classroom) throw fail(404, 'Homework not found.');
  if (user.verified && user.role === 'admin') return { homework, classroom };
  if (user.verified && user.role === 'teacher' && homework.ownerId === user.id) {
    return { homework, classroom };
  }
  if (user.role === 'student' && isClassMember(store, user, homework.classId)) {
    return { homework, classroom };
  }
  throw fail(404, 'Homework not found.');
}

function requireClassWrite(user, homework) {
  if (!(user.verified && user.role === 'teacher' && homework.ownerId === user.id)) {
    throw fail(403, 'Only the assignment teacher can change this work.');
  }
}

function blankState(homeworkId, userId, stamp) {
  return {
    id: `${homeworkId}:${userId}`,
    homeworkId,
    userId,
    done: false,
    doneAt: null,
    submissionText: '',
    submittedAt: null,
    submissionRevision: 0,
    feedback: [],
    createdAt: stamp,
    updatedAt: stamp
  };
}

function saveState(store, state, stamp) {
  store.put('homeworkStates', { ...state, updatedAt: stamp });
  return store.get('homeworkStates', state.id);
}

function parseHomeworkFields(body, { partial = false } = {}) {
  const fields = {};
  if (!partial || has(body, 'title')) fields.title = str(body?.title, 140);
  if (!partial || has(body, 'subject')) fields.subject = str(body?.subject, 80, false);
  if (!partial || has(body, 'instructions')) fields.instructions = str(body?.instructions, 8000, false);
  if (!partial || has(body, 'dueDate')) fields.dueDate = dateOnly(body?.dueDate, true);
  if (!partial || has(body, 'dueTime')) fields.dueTime = clock(body?.dueTime, false);
  return fields;
}

/**
 * Validated class-assignment write shared by the HTTP route and the weekly-plan
 * importer. Callers must have resolved `classroom` through classAccess(); this
 * helper re-checks the current owner and archived state before writing.
 */
export function createClassAssignment(store, user, classroom, body) {
  requireVerified(user, ['teacher']);
  if (!classroom || classroom.archived || classroom.teacherId !== user.id) {
    throw fail(403, 'Only the teacher who owns this class can add assignments.');
  }
  const fields = parseHomeworkFields(body);
  const stamp = now();
  const homework = {
    id: id(),
    kind: 'class',
    source: 'teacher',
    ownerId: user.id,
    classId: classroom.id,
    ...fields,
    createdAt: stamp,
    updatedAt: stamp
  };
  store.put('homework', homework);
  return homework;
}

/**
 * Validated field update for an existing class assignment. Submission state
 * and feedback live in homeworkStates and are deliberately untouched here.
 */
export function updateClassAssignment(store, user, homework, body) {
  requireClassWrite(user, homework);
  const fields = parseHomeworkFields(body, { partial: true });
  const updated = { ...homework, ...fields, updatedAt: now() };
  store.put('homework', updated);
  return updated;
}


function matchesView(homework, view, today) {
  return view === 'all' || dueBucket(homework.dueDate, today) === view;
}

function accessibleHomework(store, user, { includeAdminClasses = true } = {}) {
  return store.list('homework').filter((homework) => {
    if (homework.kind === 'personal') return homework.ownerId === user.id;
    if (user.verified && user.role === 'admin') return includeAdminClasses;
    if (user.verified && user.role === 'teacher' && homework.ownerId === user.id) return true;
    return user.role === 'student' && isClassMember(store, user, homework.classId);
  });
}

function sortHomework(items) {
  return items.sort((a, b) => (
    String(a.dueDate).localeCompare(String(b.dueDate))
    || String(a.dueTime ?? '23:59').localeCompare(String(b.dueTime ?? '23:59'))
    || String(a.createdAt).localeCompare(String(b.createdAt))
  ));
}

function buildChecklistSteps(homework) {
  const clip = (text, max = 220) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
  const sentences = String(homework.instructions ?? '')
    .split(/\n+|(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, 4)
    .map((part) => clip(part));
  const texts = [`Read the assignment: ${homework.title}.`];
  if (homework.subject) texts.push(`Get your ${homework.subject} materials ready.`);
  for (const sentence of sentences) texts.push(`Work through: ${sentence}`);
  texts.push('Review your work against the instructions.');
  texts.push('Mark this task done when finished. Submitting and teacher feedback are separate.');
  return texts.map((text, index) => ({ id: `step-${index + 1}`, text }));
}

// ---------------------------------------------------------------- family

function findUserByUsername(store, username) {
  const needle = username.toLowerCase();
  return store.list('users').find((user) => String(user.username).toLowerCase() === needle) || null;
}

function normalizeRequestedUsername(value) {
  const text = str(value, 80).toLowerCase();
  // Usernames are handles, not free-form display names. Rejecting arbitrary
  // text keeps request receipts and unmatched review rows bounded and safe.
  if (!/^[a-z0-9][a-z0-9._-]{2,23}$/.test(text)) {
    throw fail(400, 'Enter the child\'s school username.');
  }
  return text;
}

function familyProfile(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    campus: user.campus,
    verified: Boolean(user.verified)
  };
}

function isActiveStudent(user) {
  return Boolean(user && user.role === 'student' && user.verified);
}

function blockedBetween(store, leftId, rightId) {
  if (!leftId || !rightId || leftId === rightId) return false;
  return store.list('blocks').some((block) => (
    (block.fromId === leftId && block.toId === rightId)
    || (block.fromId === rightId && block.toId === leftId)
  ));
}

function classOwnerIsCurrent(store, classroom) {
  if (!classroom || classroom.archived) return false;
  const owner = store.get('users', classroom.teacherId);
  return Boolean(owner && owner.role === 'teacher' && owner.verified);
}

function assignmentOwnerIsCurrent(store, homework) {
  if (!homework || homework.kind !== 'class' || !homework.classId) return false;
  const classroom = store.get('classes', homework.classId);
  if (!classroom || classroom.archived || classroom.teacherId !== homework.ownerId) return false;
  return classOwnerIsCurrent(store, classroom);
}

function setOwnerIsCurrent(store, set) {
  if (!set) return false;
  const owner = store.get('users', set.ownerId);
  if (!owner || !owner.verified) return false;
  if (set.classId) {
    const classroom = store.get('classes', set.classId);
    return Boolean(
      classroom
      && !classroom.archived
      && classroom.teacherId === owner.id
      && owner.role === 'teacher'
    );
  }
  // Direct shares are only meaningful while their owner is still eligible.
  if (owner.role === 'student') return isApprovedStudent(store, owner);
  return true;
}

/**
 * A share row is only a claim. Re-check the recipient's live account, the
 * owner and any block before treating it as an active grant.
 */
function directShareIsCurrent(store, set, share, recipient) {
  if (!set || !share || !recipient) return false;
  if (share.setId !== set.id || share.userId !== recipient.id) return false;
  if (!recipient.verified) return false;
  if (recipient.role === 'student' && !isApprovedStudent(store, recipient)) return false;
  const owner = store.get('users', set.ownerId);
  if (!owner || !setOwnerIsCurrent(store, set)) return false;
  if (blockedBetween(store, recipient.id, owner.id)) return false;
  return true;
}

/**
 * The DTO is viewer-aware. A pending parent gets a safe receipt with no child
 * identity; a verified admin can review a safe child profile; a linked parent
 * sees the child only while the approved link is still live.
 */
function linkView(store, link, viewer) {
  const parent = store.get('users', link.parentId);
  const child = link.childId ? store.get('users', link.childId) : null;
  const administrator = Boolean(viewer?.verified && viewer.role === 'admin');
  const parentViewer = Boolean(viewer?.role === 'parent' && viewer.id === link.parentId);
  const childViewer = Boolean(viewer?.role === 'student' && link.childId === viewer.id);
  const approvedForParent = Boolean(
    link.status === 'approved'
    && parent
    && child
    && linkedChild(store, parent, child.id)
  );
  const childVisible = administrator || childViewer || (parentViewer && approvedForParent);
  const parentVisible = administrator || parentViewer || childViewer;
  return {
    id: link.id,
    parentId: link.parentId,
    childId: childVisible ? link.childId ?? null : null,
    status: link.status,
    relationship: link.relationship ?? '',
    requestedAt: link.requestedAt,
    approvedAt: link.approvedAt ?? null,
    approvedBy: link.approvedBy ?? null,
    revokedAt: link.revokedAt ?? null,
    revokedBy: link.revokedBy ?? null,
    targetLabel: administrator || parentViewer ? link.requestedUsername ?? null : null,
    parent: parentVisible ? familyProfile(parent) : null,
    child: childVisible ? familyProfile(child) : null
  };
}

function requireAdmin(user) {
  if (!(user?.verified && user.role === 'admin')) {
    throw fail(403, 'Verified administrator access required.');
  }
  return user;
}

function requireParent(user) {
  if (!(user?.role === 'parent')) throw fail(403, 'Parent access required.');
  return user;
}

function requireLinkedChild(store, parent, childId) {
  requireParent(parent);
  if (!linkedChild(store, parent, childId)) {
    throw fail(403, 'This child is not linked to your account.');
  }
  const child = store.get('users', childId);
  if (!child || child.role !== 'student') throw fail(404, 'Linked child not found.');
  if (!child.verified) throw fail(403, 'This child\'s account is not currently active.');
  return child;
}

function childClassIds(store, child) {
  const ids = new Set();
  if (!isActiveStudent(child)) return ids;
  for (const membership of store.list('memberships')) {
    if (membership.userId !== child.id || membership.status !== 'approved') continue;
    const classroom = store.get('classes', membership.classId);
    // A live class also requires a currently verified owner teacher.
    if (!classOwnerIsCurrent(store, classroom)) continue;
    if (isClassMember(store, child, membership.classId)) ids.add(membership.classId);
  }
  return ids;
}

function childAssignments(store, child, view = 'all') {
  const classIds = childClassIds(store, child);
  const today = schoolDate();
  return sortHomework(
    store.list('homework').filter((homework) => (
      homework.kind === 'class'
      && homework.classId
      && classIds.has(homework.classId)
      && assignmentOwnerIsCurrent(store, homework)
      && matchesView(homework, view, today)
    ))
  );
}

function shareTo(store, setId, userId) {
  return store.list('setShares').find((share) => share.setId === setId && share.userId === userId) || null;
}

function permittedSetAccess(store, parent, child, set) {
  if (!set) return null;
  if (set.draft === true || set.status === 'draft') return null;
  if (!setOwnerIsCurrent(store, set)) return null;
  if (set.classId) {
    const classroom = store.get('classes', set.classId);
    if (!classroom || classroom.archived) return null;
    if (set.published !== true) return null;
    if (classroom.teacherId !== set.ownerId) return null;
    if (!childClassIds(store, child).has(set.classId)) return null;
    return 'class';
  }
  if (set.ownerId === parent.id) return 'owner';
  const childShare = shareTo(store, set.id, child.id);
  if (directShareIsCurrent(store, set, childShare, child)) return 'shared-child';
  const parentShare = shareTo(store, set.id, parent.id);
  if (directShareIsCurrent(store, set, parentShare, parent)) return 'shared-parent';
  return null;
}

function requirePermittedSet(store, parent, child, setId) {
  const set = store.get('sets', setId);
  const via = permittedSetAccess(store, parent, child, set);
  if (!via) throw fail(404, 'That study set is not available for this child.');
  return { set, via };
}

function setCards(set) {
  return (set.cards ?? []).map((card) => ({
    id: card.id,
    prompt: card.prompt,
    answer: card.answer
  }));
}

function normalizeAnswer(value) {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

// -------------------------------------------------------------- reminders

function defaultPreferences(userId) {
  return {
    id: userId,
    userId,
    inAppDueTomorrow: false,
    digestTime: '19:00',
    timezone: SCHOOL_TIMEZONE,
    updatedAt: null
  };
}

function preferencesFor(store, userId) {
  const stored = store.get('reminderPreferences', userId);
  return stored ? { ...defaultPreferences(userId), ...stored } : defaultPreferences(userId);
}

function preferencesView(preferences) {
  return {
    id: preferences.userId,
    userId: preferences.userId,
    inAppDueTomorrow: Boolean(preferences.inAppDueTomorrow),
    digestTime: preferences.digestTime,
    timezone: preferences.timezone,
    updatedAt: preferences.updatedAt ?? null
  };
}

function reminderItem(store, homework, state, child = null) {
  const classroom = homework.classId ? store.get('classes', homework.classId) : null;
  return {
    homeworkId: homework.id,
    title: homework.title,
    subject: homework.subject ?? '',
    dueDate: homework.dueDate,
    dueTime: homework.dueTime ?? null,
    kind: homework.kind,
    source: homework.source,
    className: classroom?.title ?? null,
    childId: child?.id ?? null,
    childName: child?.displayName ?? null,
    done: Boolean(state?.done),
    submitted: Boolean(state?.submittedAt)
  };
}

function unfinished(item, state) {
  return item.dueDate && !state?.done && !state?.submittedAt;
}

/**
 * Unfinished work due tomorrow that this user may currently see. This is the
 * single permission-aware source for in-app due reminders and Web Push, so a
 * revoked class membership, archived class, unverified teacher or revoked
 * family link stops both channels. It intentionally returns records, not a
 * lockscreen payload; callers must never expose private names or assignment
 * text to a push provider.
 */
export function dueTomorrowEntries(store, user, { today = schoolDate() } = {}) {
  const target = addDays(today, 1);
  const entries = [];
  const seen = new Set();
  const add = (homework, state, child = null) => {
    if (homework.dueDate !== target || !unfinished(homework, state)) return;
    const key = `${child?.id ?? ''}:${homework.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({ homework, state: state ?? null, child: child ?? null });
  };

  if (user.role === 'parent') {
    for (const link of store.list('familyLinks')) {
      if (link.parentId !== user.id || link.status !== 'approved') continue;
      const child = store.get('users', link.childId);
      if (!child || !isActiveStudent(child) || !linkedChild(store, user, child.id)) continue;
      for (const homework of childAssignments(store, child)) {
        add(homework, stateFor(store, homework.id, child.id), child);
      }
    }
  } else {
    for (const homework of accessibleHomework(store, user, { includeAdminClasses: false })) {
      add(homework, stateFor(store, homework.id, user.id));
    }
  }
  return entries;
}

function enrollmentTimestamp(membership) {
  for (const key of ['approvedAt', 'createdAt', 'decidedAt', 'joinedAt', 'enrolledAt']) {
    if (typeof membership?.[key] !== 'string') continue;
    const stamp = Date.parse(membership[key]);
    if (Number.isFinite(stamp)) return stamp;
  }
  return null;
}

function assignmentPredatesEnrollment(homework, membership) {
  const assignedAt = typeof homework?.createdAt === 'string' ? Date.parse(homework.createdAt) : NaN;
  const enrolledAt = enrollmentTimestamp(membership);
  return Number.isFinite(assignedAt)
    && Number.isFinite(enrolledAt)
    && assignedAt < enrolledAt;
}

/**
 * Role-scoped in-app work that is past its due date and still has no recorded
 * completion or received submission. This is deliberately not a claim about
 * attendance, activity, grades or verified missing schoolwork:
 *
 * - students see only their own eligible personal/class work;
 * - parents see only current approved linked-child class work;
 * - verified teachers see only current approved pupils in their own active
 *   classes (one row per pupil/assignment).
 *
 * Removed memberships, revoked family links, archived classes, stale owners,
 * done/self-reported-complete work and received submissions are re-checked on
 * every call. When timestamps exist, an assignment created before a pupil's
 * enrollment is excluded for that pupil.
 */
export function overdueAttentionEntries(store, user, { today = schoolDate() } = {}) {
  const entries = [];
  const seen = new Set();
  const add = (homework, state, membership, { child = null, student = null } = {}) => {
    if (!homework || !isValidDateOnly(homework.dueDate) || homework.dueDate >= today) return;
    if (state?.done || state?.doneAt || state?.submittedAt) return;
    if (homework.kind === 'class' && !assignmentOwnerIsCurrent(store, homework)) return;
    if (assignmentPredatesEnrollment(homework, membership)) return;
    const key = `${child?.id ?? ''}:${student?.id ?? ''}:${homework.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({
      homework,
      state: state ?? null,
      child,
      student,
      classroom: homework.classId ? store.get('classes', homework.classId) : null
    });
  };

  if (user.role === 'parent') {
    for (const link of store.list('familyLinks')) {
      if (link.parentId !== user.id || link.status !== 'approved') continue;
      const child = store.get('users', link.childId);
      if (!child || !isActiveStudent(child) || !linkedChild(store, user, child.id)) continue;
      for (const homework of childAssignments(store, child)) {
        const membership = store.get('memberships', `${homework.classId}:${child.id}`);
        add(homework, stateFor(store, homework.id, child.id), membership, { child });
      }
    }
  } else if (user.role === 'teacher') {
    if (!user.verified) return [];
    for (const classroom of store.list('classes')) {
      if (classroom.teacherId !== user.id || !classOwnerIsCurrent(store, classroom)) continue;
      const assignments = store.list('homework').filter((homework) => (
        homework.kind === 'class'
        && homework.classId === classroom.id
        && homework.ownerId === user.id
        && assignmentOwnerIsCurrent(store, homework)
      ));
      if (!assignments.length) continue;
      for (const membership of store.list('memberships')) {
        if (membership.classId !== classroom.id || membership.status !== 'approved') continue;
        const pupil = store.get('users', membership.userId);
        if (
          !pupil
          || pupil.role !== 'student'
          || !pupil.verified
          || !isClassMember(store, pupil, classroom.id)
        ) continue;
        for (const homework of assignments) {
          add(homework, stateFor(store, homework.id, pupil.id), membership, { student: pupil });
        }
      }
    }
  } else if (user.role === 'student') {
    for (const homework of accessibleHomework(store, user, { includeAdminClasses: false })) {
      const membership = homework.kind === 'class'
        ? store.get('memberships', `${homework.classId}:${user.id}`)
        : null;
      add(homework, stateFor(store, homework.id, user.id), membership);
    }
  }

  entries.sort((a, b) => (
    String(a.homework.dueDate).localeCompare(String(b.homework.dueDate))
    || String(a.homework.createdAt ?? '').localeCompare(String(b.homework.createdAt ?? ''))
    || String(a.homework.id).localeCompare(String(b.homework.id))
  ));
  return entries;
}

// ---------------------------------------------------------------- routes

export function registerHomework(router) {
  // ------------------------------------------------------------- homework
  router.get('/api/homework', ({ store, user, query }) => {
    const view = oneOf(String(query?.view ?? query?.filter ?? query?.due ?? 'all'), VIEWS);
    const classId = optionalId(query?.classId);
    const today = schoolDate();
    let records;
    if (classId) {
      classAccess(store, user, classId);
      records = store.list('homework').filter((homework) => homework.kind === 'class' && homework.classId === classId);
    } else {
      records = accessibleHomework(store, user);
    }
    const items = sortHomework(records.filter((homework) => matchesView(homework, view, today)))
      .map((homework) => homeworkView(store, homework, user));
    return { items };
  });

  router.post('/api/homework', ({ store, user, body }) => {
    if (body?.classId !== undefined && body?.classId !== null && body?.classId !== '') {
      throw fail(400, 'Class assignments must use the class assignment form.');
    }
    const fields = parseHomeworkFields(body);
    const stamp = now();
    const homework = {
      id: id(),
      kind: 'personal',
      source: 'personal',
      ownerId: user.id,
      classId: null,
      ...fields,
      createdAt: stamp,
      updatedAt: stamp
    };
    store.put('homework', homework);
    return { item: homeworkView(store, homework, user) };
  });

  router.post('/api/homework/assignments', ({ store, user, body }) => {
    requireVerified(user, ['teacher']);
    const classId = str(body?.classId, 120);
    const classroom = classAccess(store, user, classId, true);
    if (classroom.archived) throw fail(409, 'This class is archived.');
    const homework = createClassAssignment(store, user, classroom, body);
    return { item: homeworkView(store, homework, user) };
  });

  router.patch('/api/homework/:id/state', ({ store, user, params, body }) => {
    const { homework } = requireHomeworkView(store, user, params.id);
    if (!canMarkDone(store, user, homework)) {
      throw fail(403, 'Only the student assigned this work can change its done state.');
    }
    if (typeof body?.done !== 'boolean') throw fail(400, 'done must be true or false.');
    const stamp = now();
    const existing = stateFor(store, homework.id, user.id) ?? blankState(homework.id, user.id, stamp);
    saveState(store, {
      ...existing,
      done: body.done,
      doneAt: body.done ? stamp : null
    }, stamp);
    return { item: homeworkView(store, homework, user) };
  });

  router.post('/api/homework/:id/submissions', ({ store, user, params, body }) => {
    const { homework } = requireHomeworkView(store, user, params.id);
    if (homework.kind !== 'class') throw fail(400, 'Personal tasks do not take submissions.');
    if (!(user.role === 'student' && user.verified && isClassMember(store, user, homework.classId))) {
      throw fail(403, 'Only approved students in this class can submit work.');
    }
    const text = str(body?.text, 20000);
    const stamp = now();
    const existing = stateFor(store, homework.id, user.id) ?? blankState(homework.id, user.id, stamp);
    const saved = saveState(store, {
      ...existing,
      submissionText: text,
      submittedAt: stamp,
      submissionRevision: (existing.submissionRevision ?? 0) + 1
    }, stamp);
    return { item: submissionView(store, homework, saved) };
  });

  router.get('/api/homework/:id/submissions', ({ store, user, params }) => {
    const { homework } = requireHomeworkView(store, user, params.id);
    if (homework.kind !== 'class') throw fail(400, 'Personal tasks do not have submissions.');
    if (user.role === 'student' && isClassMember(store, user, homework.classId)) {
      const state = stateFor(store, homework.id, user.id);
      return { items: state?.submittedAt ? [submissionView(store, homework, state)] : [] };
    }
    if (canReview(user, homework)) {
      const items = store.list('homeworkStates')
        .filter((state) => (
          state.homeworkId === homework.id
          && (state.submittedAt || state.done || (state.feedback ?? []).length > 0)
        ))
        .sort((a, b) => String(a.submittedAt ?? a.updatedAt).localeCompare(String(b.submittedAt ?? b.updatedAt)))
        .map((state) => submissionView(store, homework, state));
      return { items };
    }
    throw fail(403, 'You cannot review this assignment.');
  });

  router.post('/api/homework/:id/feedback', ({ store, user, params, body }) => {
    const { homework } = requireHomeworkView(store, user, params.id);
    if (homework.kind !== 'class') throw fail(400, 'Personal tasks do not take teacher feedback.');
    requireClassWrite(user, homework);
    const studentId = str(body?.studentId, 120);
    const student = store.get('users', studentId);
    if (!student || student.role !== 'student' || !isClassMember(store, student, homework.classId)) {
      throw fail(404, 'That student is not in this class.');
    }
    const text = str(body?.text, 4000);
    const stamp = now();
    const existing = stateFor(store, homework.id, studentId) ?? blankState(homework.id, studentId, stamp);
    const feedback = [
      ...(existing.feedback ?? []),
      { id: id(), text, teacherId: user.id, teacherName: user.displayName, createdAt: stamp }
    ];
    const saved = saveState(store, { ...existing, feedback }, stamp);
    return { item: submissionView(store, homework, saved) };
  });

  router.post('/api/homework/:id/breakdown', ({ store, user, params }) => {
    const { homework } = requireHomeworkView(store, user, params.id);
    return {
      item: {
        homeworkId: homework.id,
        steps: buildChecklistSteps(homework),
        method: 'rules',
        label: 'Checklist (not AI)',
        notice: 'Generated from the assignment text with fixed rules, not AI. It does not know unreleased answer keys.'
      }
    };
  });

  router.get('/api/homework/:id', ({ store, user, params }) => {
    const { homework } = requireHomeworkView(store, user, params.id);
    return { item: homeworkView(store, homework, user) };
  });

  router.patch('/api/homework/:id', ({ store, user, params, body }) => {
    const { homework } = requireHomeworkView(store, user, params.id);
    const ownPersonal = homework.kind === 'personal' && homework.ownerId === user.id;
    if (!ownPersonal) requireClassWrite(user, homework);
    const fields = parseHomeworkFields(body, { partial: true });
    const updated = { ...homework, ...fields, updatedAt: now() };
    store.put('homework', updated);
    return { item: homeworkView(store, updated, user) };
  });

  router.delete('/api/homework/:id', ({ store, user, params }) => {
    const { homework } = requireHomeworkView(store, user, params.id);
    const ownPersonal = homework.kind === 'personal' && homework.ownerId === user.id;
    if (!ownPersonal) requireClassWrite(user, homework);
    for (const state of store.list('homeworkStates')) {
      if (state.homeworkId === homework.id) store.delete('homeworkStates', state.id);
    }
    store.delete('homework', homework.id);
    return { ok: true };
  });

  // ---------------------------------------------------------------- family
  router.post('/api/family/requests', ({ store, user, body }) => {
    requireParent(user);
    const requestedUsername = normalizeRequestedUsername(body?.childUsername);
    const named = findUserByUsername(store, requestedUsername);
    if (named?.id === user.id) throw fail(400, 'A parent cannot claim their own account as a child.');
    const child = named?.role === 'student' ? named : null;
    const pending = store.list('familyLinks').filter((link) => (
      link.parentId === user.id && link.status === 'pending'
    ));
    const duplicate = pending.find((link) => (
      (child && link.childId === child.id)
      || link.requestedUsername === requestedUsername
    ));
    if (duplicate) {
      throw fail(409, 'A family link request already exists for this child.');
    }
    if (child) {
      const approved = store.list('familyLinks').find((link) => (
        link.parentId === user.id
        && link.childId === child.id
        && link.status === 'approved'
      ));
      if (approved) throw fail(409, 'A family link request already exists for this child.');
    }
    // Bound live requests per parent. Unknown and non-student usernames are
    // stored as neutral unmatched requests, so they count too.
    if (pending.length >= MAX_PENDING_FAMILY_REQUESTS) {
      throw fail(429, 'Too many pending family requests. Wait for review or withdraw one.');
    }
    const stamp = now();
    const link = {
      id: id(),
      parentId: user.id,
      childId: child?.id ?? null,
      status: 'pending',
      relationship: str(body?.relationship, 60, false),
      requestedUsername,
      requestedAt: stamp,
      requestedBy: user.id,
      approvedAt: null,
      approvedBy: null,
      revokedAt: null,
      revokedBy: null
    };
    store.put('familyLinks', link);
    // Pending receipts are intentionally identical for a real student, a
    // non-student account and a username that does not exist. The parent sees
    // only the label they supplied; a decision reveals the child.
    return { item: linkView(store, link, user) };
  });

  router.get('/api/family/requests', ({ store, user, query }) => {
    const status = query?.status === undefined || query?.status === ''
      ? null
      : oneOf(String(query.status), LINK_STATUSES);
    let links;
    if (user.verified && user.role === 'admin') {
      links = store.list('familyLinks');
    } else if (user.role === 'parent') {
      links = store.list('familyLinks').filter((link) => link.parentId === user.id);
    } else {
      throw fail(403, 'Only parents and administrators can list family requests.');
    }
    if (status) links = links.filter((link) => link.status === status);
    links.sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt)));
    return { items: links.map((link) => linkView(store, link, user)) };
  });

  router.patch('/api/family/requests/:id', ({ store, user, params, body }) => {
    requireAdmin(user);
    const link = store.get('familyLinks', params.id);
    if (!link) throw fail(404, 'Family request not found.');
    if (link.parentId === user.id || link.childId === user.id) {
      throw fail(400, 'Administrators cannot approve or revoke their own family link.');
    }
    const status = oneOf(body?.status, ['approved', 'revoked']);
    const stamp = now();
    let updated;
    if (status === 'approved') {
      if (link.status !== 'pending') throw fail(409, 'Only a pending family request can be approved.');
      const parent = store.get('users', link.parentId);
      const child = store.get('users', link.childId);
      if (!parent || parent.role !== 'parent' || !child || child.role !== 'student') {
        throw fail(409, 'This family request no longer refers to a parent and student.');
      }
      // A verified administrator approving a guardian link is the verification
      // event for the parent account. Without this write the parent would pass
      // approval but access.mjs linkedChild() would still deny every request.
      updated = {
        ...link,
        status: 'approved',
        approvedAt: stamp,
        approvedBy: user.id
      };
      store.tx(() => {
        if (!parent.verified) {
          store.put('users', {
            ...parent,
            verified: true,
            approvalStatus: 'approved',
            verifiedAt: stamp,
            verifiedBy: user.id
          });
        }
        store.put('familyLinks', updated);
      });
      return { item: linkView(store, updated, user) };
    }
    updated = {
      ...link,
      status: 'revoked',
      revokedAt: stamp,
      revokedBy: user.id
    };
    store.put('familyLinks', updated);
    return { item: linkView(store, updated, user) };
  });

  router.get('/api/family/links', ({ store, user, query }) => {
    const status = query?.status === undefined || query?.status === ''
      ? null
      : oneOf(String(query.status), LINK_STATUSES);
    let links;
    if (user.verified && user.role === 'admin') {
      links = store.list('familyLinks');
    } else if (user.role === 'parent') {
      links = store.list('familyLinks').filter((link) => link.parentId === user.id);
    } else if (user.role === 'student') {
      links = store.list('familyLinks').filter((link) => link.childId === user.id);
    } else {
      throw fail(403, 'Family links are not available for this account.');
    }
    if (status) links = links.filter((link) => link.status === status);
    links.sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt)));
    return { items: links.map((link) => linkView(store, link, user)) };
  });

  router.delete('/api/family/links/:id', ({ store, user, params }) => {
    const link = store.get('familyLinks', params.id);
    if (!link) throw fail(404, 'Family link not found.');
    const familyMember = link.parentId === user.id || link.childId === user.id;
    const administrator = user.verified && user.role === 'admin';
    if (!familyMember && !administrator) throw fail(403, 'You cannot change this family link.');
    if (link.status === 'revoked') return { item: linkView(store, link, user) };
    const updated = {
      ...link,
      status: 'revoked',
      revokedAt: now(),
      revokedBy: user.id
    };
    store.put('familyLinks', updated);
    return { item: linkView(store, updated, user) };
  });

  router.get('/api/family/children', ({ store, user }) => {
    requireParent(user);
    const items = store.list('familyLinks')
      .filter((link) => link.parentId === user.id && link.status === 'approved')
      .filter((link) => linkedChild(store, user, link.childId))
      .map((link) => {
        const child = store.get('users', link.childId);
        return {
          linkId: link.id,
          linkedAt: link.approvedAt ?? link.requestedAt,
          child: publicUser(child)
        };
      });
    return { items };
  });

  router.get('/api/family/children/:childId/homework', ({ store, user, params, query }) => {
    const child = requireLinkedChild(store, user, params.childId);
    const view = query?.view === undefined || query?.view === ''
      ? 'all'
      : oneOf(String(query.view), VIEWS);
    return { items: childAssignments(store, child, view).map((homework) => parentHomeworkView(store, homework, child)) };
  });

  router.get('/api/family/children/:childId/homework/:homeworkId', ({ store, user, params }) => {
    const child = requireLinkedChild(store, user, params.childId);
    const homework = store.get('homework', params.homeworkId);
    if (
      !homework
      || homework.kind !== 'class'
      || !assignmentOwnerIsCurrent(store, homework)
      || !childClassIds(store, child).has(homework.classId)
    ) {
      throw fail(404, 'That assignment is not available for this child.');
    }
    return { item: parentHomeworkView(store, homework, child) };
  });

  router.get('/api/family/children/:childId/quiz-sets', ({ store, user, params }) => {
    const child = requireLinkedChild(store, user, params.childId);
    const items = store.list('sets')
      .map((set) => ({ set, via: permittedSetAccess(store, user, child, set) }))
      .filter((entry) => entry.via)
      .map(({ set, via }) => {
        const classroom = set.classId ? store.get('classes', set.classId) : null;
        return {
          id: set.id,
          title: set.title,
          subject: set.subject ?? '',
          classId: set.classId ?? null,
          className: classroom?.title ?? null,
          owner: publicUser(store.get('users', set.ownerId)),
          cardCount: (set.cards ?? []).length,
          published: Boolean(set.published),
          version: set.version ?? 1,
          updatedAt: set.updatedAt ?? set.createdAt,
          accessVia: via,
          keysIncluded: true,
          keyLabel: 'Parent-view answer key'
        };
      })
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return { items };
  });

  router.get('/api/family/children/:childId/quiz-sets/:setId', ({ store, user, params }) => {
    const child = requireLinkedChild(store, user, params.childId);
    const { set, via } = requirePermittedSet(store, user, child, params.setId);
    const classroom = set.classId ? store.get('classes', set.classId) : null;
    return {
      item: {
        id: set.id,
        title: set.title,
        subject: set.subject ?? '',
        classId: set.classId ?? null,
        className: classroom?.title ?? null,
        owner: publicUser(store.get('users', set.ownerId)),
        version: set.version ?? 1,
        published: Boolean(set.published),
        accessVia: via,
        cards: setCards(set),
        keysIncluded: true,
        keyLabel: 'Parent-view answer key',
        notice: 'Answer keys are shown only for sets this linked child may already use. Draft keys are not exposed.'
      }
    };
  });

  router.post('/api/family/children/:childId/quiz-sets/:setId/check', ({ store, user, params, body }) => {
    const child = requireLinkedChild(store, user, params.childId);
    const { set } = requirePermittedSet(store, user, child, params.setId);
    if (!Array.isArray(body?.answers)) throw fail(400, 'Answers must be a list.');
    const cards = setCards(set);
    if (body.answers.length > cards.length) throw fail(400, 'Too many answers for this set.');
    const answers = new Map();
    for (const entry of body.answers) {
      if (!entry || typeof entry !== 'object') throw fail(400, 'Each answer needs a card and text.');
      const cardId = str(entry.cardId, 120);
      if (!answers.has(cardId)) answers.set(cardId, str(entry.answer, 4000, false));
    }
    const results = cards.map((card) => {
      const answer = answers.get(card.id) ?? '';
      return {
        cardId: card.id,
        answer,
        expected: card.answer,
        correct: Boolean(answer) && normalizeAnswer(answer) === normalizeAnswer(card.answer)
      };
    });
    const correct = results.filter((result) => result.correct).length;
    const stamp = now();
    store.put('familyQuizAttempts', {
      id: id(),
      parentId: user.id,
      childId: child.id,
      setId: set.id,
      correct,
      total: cards.length,
      createdAt: stamp
    });
    return {
      item: {
        setId: set.id,
        childId: child.id,
        correct,
        total: cards.length,
        score: { correct, total: cards.length },
        results,
        keysIncluded: true,
        checkedAt: stamp
      }
    };
  });

  // ------------------------------------------------------------- reminders
  router.get('/api/reminders/preferences', ({ store, user }) => {
    const preferences = preferencesFor(store, user.id);
    return { item: preferencesView(preferences), delivery: DELIVERY };
  });

  router.patch('/api/reminders/preferences', ({ store, user, body }) => {
    for (const channel of ['email', 'push', 'sms', 'externalDelivery']) {
      if (body?.[channel] === true) {
        throw fail(400, 'Out-of-app email, push and text reminders are not available without an approved delivery provider.');
      }
    }
    const patch = {};
    let changed = false;
    if (has(body, 'inAppDueTomorrow')) {
      if (typeof body.inAppDueTomorrow !== 'boolean') throw fail(400, 'inAppDueTomorrow must be true or false.');
      patch.inAppDueTomorrow = body.inAppDueTomorrow;
      changed = true;
    }
    if (has(body, 'digestTime')) {
      const value = str(body.digestTime, 5);
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw fail(400, 'Reminder time must be HH:mm (24-hour).');
      patch.digestTime = value;
      changed = true;
    }
    if (has(body, 'timezone')) {
      patch.timezone = oneOf(body.timezone, [SCHOOL_TIMEZONE]);
      changed = true;
    }
    if (!changed) throw fail(400, 'No supported reminder preference was provided.');
    const stamp = now();
    const existing = store.get('reminderPreferences', user.id) ?? defaultPreferences(user.id);
    const updated = {
      ...existing,
      id: user.id,
      userId: user.id,
      ...patch,
      createdAt: existing.createdAt ?? stamp,
      updatedAt: stamp
    };
    store.put('reminderPreferences', updated);
    return { item: preferencesView(updated), delivery: DELIVERY };
  });

  router.get('/api/reminders/due', ({ store, user }) => {
    const preferences = preferencesFor(store, user.id);
    const items = new Map();
    for (const { homework, state, child } of dueTomorrowEntries(store, user)) {
      const key = `${child?.id ?? ''}:${homework.id}`;
      if (!items.has(key)) items.set(key, reminderItem(store, homework, state, child));
    }
    const enabled = Boolean(preferences.inAppDueTomorrow);
    return {
      items: enabled ? [...items.values()].sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate))) : [],
      meta: {
        date: addDays(schoolDate(), 1),
        timezone: SCHOOL_TIMEZONE,
        enabled,
        digestTime: preferences.digestTime,
        externalDelivery: DELIVERY,
        notice: 'In-app reminders appear only while this app is open. Email, push and text delivery are not available without an approved provider.'
      }
    };
  });
}
