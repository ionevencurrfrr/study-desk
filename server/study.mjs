// Shared study sets, practice, reports and asynchronous peer challenges.
//
// Privacy model (server enforced, never inferred from UI state):
// - A set is private to its owner until it is explicitly shared with a named
//   mutually-accepted peer, or published by the verified owner teacher to a
//   class that the viewer belongs to.
// - Parents only see a linked child's published class sets and sets explicitly
//   shared with that child. A child's private personal sets are not exposed.
// - Peer challenges require arePeers() from the social domain plus view access
//   for both students. Challenge questions are an immutable server snapshot.
// - Quiz/challenge answers are never returned before the viewer submits.
// - practiceEvents are written by the server after validated scoring with a
//   deterministic id, so a completion can never be recorded (or counted) twice.

import { randomInt } from 'node:crypto';
import { fail, id, now, str, oneOf, publicUser } from './utils.mjs';
import { classAccess, isClassMember, isApprovedStudent, linkedChild, requireVerified } from './access.mjs';
// Social owns peer relationships and blocks. Import the real gate statically:
// a temporary dynamic import/fallback could silently diverge from live blocks
// and revoked connections.
import { arePeers } from './social.mjs';
import { policyAllows } from './school-admin.mjs';

const CARD_PROMPT_MAX = 500;
const CARD_ANSWER_MAX = 1000;
const SOURCE_MAX = 50_000;
const MAX_CARDS = 200;
const MAX_VERSIONS = 20;
const CHALLENGE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SHARE_ROLES = Object.freeze(['student', 'teacher', 'parent']);
const ADULT_ROLES = Object.freeze(['teacher', 'parent']);
const REPORT_DISCLAIMER =
  'Student-reported issue. This is not an official grade or a verified answer key; a teacher or administrator must review it.';
const PRACTICE_DISCLAIMER =
  'Practice result only — it is not a class grade and it does not measure intelligence.';

function optionalText(value, max = SOURCE_MAX) {
  if (value === undefined || value === null) return '';
  return str(value, max, false);
}

function optionalId(value) {
  if (value === undefined || value === null || value === '') return null;
  const text = str(value, 200);
  return text;
}

function intBetween(value, min, max, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw fail(400, `Value must be a whole number from ${min} to ${max}.`);
  }
  return number;
}

function normalizeAnswer(value) {
  // Only spelling/punctuation normalization: never strip math operators such
  // as +, -, =, /, %, < or >.
  return String(value ?? '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/u, '')
    .trim();
}

// An explicit semicolon separates accepted alternatives ("x = 4; 4").
// Semicolons are never inferred as alternate answers; commas and hyphens stay
// part of the answer so signs and ranges are preserved.
function answerAlternatives(answer) {
  return String(answer ?? '')
    .split(';')
    .map((part) => normalizeAnswer(part))
    .filter(Boolean);
}

function answerMatches(submitted, expected) {
  const normalized = normalizeAnswer(submitted);
  if (!normalized) return false;
  if (normalized === normalizeAnswer(expected)) return true;
  return answerAlternatives(expected).includes(normalized);
}

// Multiple-choice options must be one exact choice, not the raw "a; b" list:
// clicking the correct option must score as that option, while typed answers may
// still use any declared alternative.
function displayAnswer(answer) {
  const parts = String(answer ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);
  return parts[0] ?? String(answer ?? '').trim();
}

function shuffle(values) {
  const copy = [...values];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = randomInt(index + 1);
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy;
}

function cleanCards(rawCards) {
  if (!Array.isArray(rawCards)) throw fail(400, 'Cards must be a list.');
  if (rawCards.length === 0) throw fail(400, 'Add at least one card.');
  if (rawCards.length > MAX_CARDS) throw fail(400, `A set can have at most ${MAX_CARDS} cards.`);
  const seen = new Set();
  return rawCards.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw fail(400, 'Each card needs a prompt and an answer.');
    }
    const prompt = str(raw.prompt, CARD_PROMPT_MAX);
    const answer = str(raw.answer, CARD_ANSWER_MAX);
    let cardId = typeof raw.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(raw.id) ? raw.id : id();
    if (seen.has(cardId)) cardId = id();
    seen.add(cardId);
    return { id: cardId, prompt, answer };
  });
}

function cloneCards(cards) {
  return cards.map((card) => ({ ...card }));
}

function snapshot(set) {
  return {
    version: set.version,
    title: set.title,
    subject: set.subject,
    sourceText: set.sourceText,
    cards: cloneCards(set.cards),
    savedAt: now(),
  };
}

function setById(store, setId) {
  const set = store.get('sets', setId);
  if (!set) throw fail(404, 'Study set not found.');
  return set;
}

function shareFor(store, setId, userId) {
  return store.list('setShares').find((share) => share.setId === setId && share.userId === userId) || null;
}

function currentRecord(store, user) {
  return user?.id ? store.get('users', user.id) : null;
}

/** The viewer is the verified teacher who currently owns control of this class. */
function classSetControlledBy(store, user, set) {
  const actor = currentRecord(store, user) ?? user;
  if (!actor || !set?.classId || set.ownerId !== actor.id) return false;
  if (!actor.verified || actor.role !== 'teacher') return false;
  const classroom = store.get('classes', set.classId);
  return Boolean(classroom && !classroom.archived && classroom.teacherId === actor.id);
}

function teachesCurrentPupil(store, teacher, pupil) {
  if (!teacher?.verified || teacher.role !== 'teacher') return false;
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

function verifiedAdultPeers(store, a, b) {
  if (!a?.verified || !b?.verified) return false;
  if (!ADULT_ROLES.includes(a.role) || !ADULT_ROLES.includes(b.role)) return false;
  if (!a.campus || a.campus !== b.campus) return false;
  // Teacher <-> parent is intentionally narrower: it needs a linked child in
  // the teacher's current class, handled before this same-campus rule.
  return !(
    (a.role === 'teacher' && b.role === 'parent') ||
    (a.role === 'parent' && b.role === 'teacher')
  );
}

/**
 * A share is only a key while the named relationship is current. Every read
 * re-checks this against live records, so a block, removed connection, revoked
 * family link, class-membership revocation or changed class teacher revokes
 * access immediately even though the setShares row still exists.
 */
function sharingRelationship(store, ownerInput, targetInput, set) {
  if (!set || !ownerInput?.id || !targetInput?.id) return false;
  const owner = currentRecord(store, ownerInput);
  const target = currentRecord(store, targetInput);
  if (!owner || !target || owner.id === target.id) return false;
  if (owner.id !== set.ownerId) return false;
  if (!SHARE_ROLES.includes(owner.role) || !SHARE_ROLES.includes(target.role)) return false;
  if (!owner.verified || !target.verified) return false;
  if (owner.role === 'student' && target.role === 'student') {
    return arePeers(store, owner, target);
  }
  if (
    (owner.role === 'teacher' && target.role === 'student') ||
    (owner.role === 'student' && target.role === 'teacher')
  ) {
    const teacher = owner.role === 'teacher' ? owner : target;
    const pupil = owner.role === 'student' ? owner : target;
    return teachesCurrentPupil(store, teacher, pupil);
  }
  if (
    (owner.role === 'parent' && target.role === 'student') ||
    (owner.role === 'student' && target.role === 'parent')
  ) {
    const parent = owner.role === 'parent' ? owner : target;
    const child = owner.role === 'student' ? owner : target;
    return linkedParentChild(store, parent, child);
  }
  if (
    (owner.role === 'teacher' && target.role === 'parent') ||
    (owner.role === 'parent' && target.role === 'teacher')
  ) {
    const teacher = owner.role === 'teacher' ? owner : target;
    const parent = owner.role === 'parent' ? owner : target;
    return teacherParentThroughChild(store, teacher, parent);
  }
  return verifiedAdultPeers(store, owner, target);
}

export function setAccess(store, user, set) {
  if (!user || !set) return { view: false, edit: false, via: 'none' };
  const viewer = currentRecord(store, user) ?? user;
  if (set.ownerId === viewer.id) {
    // Personal sets are private owner work even before community approval.
    // Class sets are different: control follows the verified teacher who
    // currently owns the class, so an unverified or removed teacher loses it.
    if (!set.classId) return { view: true, edit: true, via: 'owner' };
    if (classSetControlledBy(store, viewer, set)) return { view: true, edit: true, via: 'owner' };
  }

  if (viewer.verified && viewer.role === 'admin') {
    const reported = store.list('setReports').some((report) => report.setId === set.id);
    if (set.published || reported) return { view: true, edit: false, via: 'admin' };
  }

  if (set.published && set.classId) {
    const classroom = store.get('classes', set.classId);
    if (classroom && !classroom.archived && isClassMember(store, viewer, set.classId)) {
      return { view: true, edit: false, via: 'class' };
    }
  }

  const share = shareFor(store, set.id, viewer.id);
  if (share) {
    if (set.classId && !set.published) return { view: false, edit: false, via: 'none' };
    const owner = store.get('users', set.ownerId);
    if (!sharingRelationship(store, owner, viewer, set)) {
      return { view: false, edit: false, via: 'none' };
    }
    if (set.classId && !isClassMember(store, viewer, set.classId)) {
      return { view: false, edit: false, via: 'none' };
    }
    return {
      view: true,
      // Class material stays under the teacher's review control, so class sets
      // are view-only even when explicitly shared.
      edit: share.permission === 'edit' && !set.classId,
      via: 'shared',
      permission: share.permission,
    };
  }
  return { view: false, edit: false, via: 'none' };
}

function requireSetView(store, user, setId) {
  const set = setById(store, setId);
  const access = setAccess(store, user, set);
  if (!access.view) throw fail(403, 'You do not have access to this study set.');
  return { set, access };
}

function requireSetEdit(store, user, setId) {
  const { set, access } = requireSetView(store, user, setId);
  if (!access.edit) throw fail(403, 'You cannot edit this study set.');
  if (set.classId) {
    if (!classSetControlledBy(store, user, set)) {
      throw fail(403, 'Class study sets can only be edited by their verified owner teacher.');
    }
    const classroom = store.get('classes', set.classId);
    if (!classroom || classroom.archived) throw fail(409, 'That class is archived.');
  }
  return { set, access };
}

function eventClassId(store, user, set) {
  if (!set.classId) return null;
  return isClassMember(store, user, set.classId) ? set.classId : null;
}

function setDTO(store, set, access, viewerId, { detail = false } = {}) {
  const owner = store.get('users', set.ownerId);
  const share = access.via === 'shared' ? shareFor(store, set.id, viewerId) : null;
  const viewer = store.get('users', viewerId);
  const canSeeSource = access.via === 'owner' || Boolean(access.edit);
  const ownerView = canSeeSource && owner ? publicUser(owner) : owner
    ? { id: owner.id, displayName: owner.displayName }
    : null;
  const dto = {
    id: set.id,
    ownerId: set.ownerId,
    owner: ownerView,
    classId: set.classId ?? null,
    title: set.title,
    subject: set.subject,
    cards: cloneCards(set.cards || []),
    published: Boolean(set.published),
    version: set.version ?? 1,
    createdAt: set.createdAt,
    updatedAt: set.updatedAt ?? set.createdAt,
    access: access.via,
    permission: access.via === 'owner' ? 'edit' : share?.permission ?? 'view',
    canEdit: Boolean(access.edit),
    canPublish: classSetControlledBy(store, viewer, set),
    canModerate: false,
  };
  // View-only recipients get the study cards, not the teacher's source text or
  // the owner's full account DTO (username/role/campus/verification).
  if (canSeeSource) dto.sourceText = set.sourceText ?? '';
  if (canModerateSet(store, viewer, set)) {
    dto.canModerate = true;
    dto.openReportCount = store
      .list('setReports')
      .filter((report) => report.setId === set.id && report.status === 'open').length;
  }
  if (access.via === 'owner') {
    dto.shares = sharesFor(store, set.id);
    // Version history is owner detail only; lists stay small and do not expose
    // old source/answer snapshots to list-level UI or logs.
    if (detail) {
      dto.versions = set.versions ?? [];
      dto.publishedAt = set.publishedAt ?? null;
    }
  }
  return dto;
}

function sharesFor(store, setId) {
  return store
    .list('setShares')
    .filter((share) => share.setId === setId)
    .map((share) => {
      const target = store.get('users', share.userId);
      return {
        userId: share.userId,
        permission: share.permission,
        createdAt: share.createdAt,
        user: publicUser(target),
      };
    });
}

function classIdsFor(store, user) {
  if (user.role === 'student') {
    return store
      .list('memberships')
      .filter((membership) => membership.userId === user.id && membership.status === 'approved')
      .map((membership) => membership.classId);
  }
  if (user.role === 'teacher') {
    return store.list('classes').filter((classroom) => classroom.teacherId === user.id).map((classroom) => classroom.id);
  }
  return [];
}

function accessibleSets(store, user) {
  const results = new Map();

  for (const set of store.list('sets')) {
    if (set.ownerId !== user.id) continue;
    const access = setAccess(store, user, set);
    if (access.view) results.set(set.id, setDTO(store, set, access, user.id));
  }

  for (const share of store.list('setShares')) {
    if (share.userId !== user.id) continue;
    const set = store.get('sets', share.setId);
    if (!set || results.has(set.id)) continue;
    const access = setAccess(store, user, set);
    if (access.view) results.set(set.id, setDTO(store, set, access, user.id));
  }

  const classIds = new Set(classIdsFor(store, user));
  for (const set of store.list('sets')) {
    if (!classIds.has(set.classId) || !set.published || results.has(set.id)) continue;
    const classroom = store.get('classes', set.classId);
    if (!classroom || classroom.archived) continue;
    if (!isClassMember(store, user, set.classId)) continue;
    results.set(set.id, setDTO(store, set, setAccess(store, user, set), user.id));
  }

  // Verified admins get a read-only list of released class material and sets
  // with a report, matching the detail access they use for moderation.
  if (user.verified && user.role === 'admin') {
    for (const set of store.list('sets')) {
      if (results.has(set.id)) continue;
      const reported = store.list('setReports').some((report) => report.setId === set.id);
      if ((set.published && set.classId) || reported) {
        results.set(set.id, setDTO(store, set, setAccess(store, user, set), user.id));
      }
    }
  }

  return [...results.values()].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

/**
 * The only sets a parent may see for a linked child: currently published class
 * material the child can still read, or a personal set currently shared with
 * the child through a live relationship. Recomputing childAccess on every
 * request makes membership/share/relationship revocation immediate and keeps
 * the child's private sets out of the family view.
 */
function familyVisibleSets(store, parent, childId) {
  if (!linkedChild(store, parent, childId)) {
    throw fail(403, 'This child is not linked to your account.');
  }
  const child = store.get('users', childId);
  if (!child || child.role !== 'student') throw fail(404, 'Linked child not found.');
  const sets = [];
  for (const set of store.list('sets')) {
    // A child's own private set must never become visible merely because the
    // child owns it.
    if (set.ownerId === child.id) continue;
    if (set.classId && !set.published) continue;
    const access = setAccess(store, child, set);
    if (!access.view) continue;
    if (access.via !== 'class' && access.via !== 'shared') continue;
    sets.push(set);
  }
  return { child, sets };
}

function familySets(store, parent, childId) {
  const { sets } = familyVisibleSets(store, parent, childId);
  return sets
    .map((set) => setDTO(store, set, { view: true, edit: false, via: 'parent' }, parent.id))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}


function buildQuestions(cards, count) {
  const selected = shuffle(cards).slice(0, count);
  return selected.map((card) => {
    const correct = new Set(answerAlternatives(card.answer));
    const seen = new Set([normalizeAnswer(displayAnswer(card.answer))]);
    const distractors = [];
    for (const candidate of cards) {
      if (answerAlternatives(candidate.answer).some((part) => correct.has(part))) continue;
      const display = displayAnswer(candidate.answer);
      const key = normalizeAnswer(display);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      distractors.push(display);
    }
    const options = shuffle(distractors).slice(0, 3);
    return {
      id: id(),
      cardId: card.id,
      prompt: card.prompt,
      answer: card.answer,
      options: options.length ? shuffle([displayAnswer(card.answer), ...options]) : null,
    };
  });
}

function publicQuestions(questions) {
  return questions.map((question) => ({
    id: question.id,
    prompt: question.prompt,
    options: question.options ? [...question.options] : null,
  }));
}

function readAnswers(body, questions) {
  let answers = body?.answers;
  if (Array.isArray(answers)) {
    const mapped = {};
    for (const entry of answers) {
      if (!entry || typeof entry !== 'object') continue;
      const key = entry.questionId ?? entry.id;
      if (typeof key === 'string') mapped[key] = entry.answer;
    }
    answers = mapped;
  }
  if (!answers || typeof answers !== 'object') {
    throw fail(400, 'Answers must be an object keyed by question id.');
  }
  const cleaned = {};
  for (const question of questions) {
    if (!Object.prototype.hasOwnProperty.call(answers, question.id)) {
      throw fail(400, 'Answer every question before submitting.');
    }
    const value = answers[question.id];
    if (typeof value !== 'string') throw fail(400, 'Each answer must be text.');
    if (value.length > 2000) throw fail(400, 'An answer is too long.');
    cleaned[question.id] = value;
  }
  return cleaned;
}

function grade(questions, answers) {
  const results = questions.map((question) => {
    const submitted = answers[question.id] ?? '';
    return {
      questionId: question.id,
      prompt: question.prompt,
      yourAnswer: submitted,
      correctAnswer: question.answer,
      correct: answerMatches(submitted, question.answer),
    };
  });
  const correct = results.filter((result) => result.correct).length;
  return { correct, total: questions.length, results };
}

function recordPracticeEvent(store, {
  eventId,
  userId,
  setId,
  classId,
  correct,
  total,
  source,
  attemptId = null,
  challengeId = null,
}) {
  // Deterministic id + existence check: a repeated or replayed completion can
  // never create a second score event.
  if (store.get('practiceEvents', eventId)) return store.get('practiceEvents', eventId);
  return store.put('practiceEvents', {
    id: eventId,
    userId,
    setId,
    classId: classId ?? null,
    correct,
    total,
    source,
    attemptId,
    challengeId,
    createdAt: now(),
  });
}

function reportEvidence(store, report) {
  if (report.evidence) return report.evidence;
  const set = store.get('sets', report.setId);
  const card = set && report.cardId ? (set.cards || []).find((item) => item.id === report.cardId) : null;
  return {
    setId: report.setId,
    classId: set?.classId ?? null,
    ownerId: set?.ownerId ?? null,
    setTitle: set?.title ?? 'Study set',
    subject: set?.subject ?? '',
    version: set?.version ?? null,
    cardId: report.cardId ?? null,
    cardPrompt: card?.prompt ?? null,
    cardAnswer: card?.answer ?? null,
  };
}

function reportDTO(store, report, viewer) {
  const evidence = reportEvidence(store, report);
  const dto = {
    id: report.id,
    setId: report.setId,
    setTitle: evidence.setTitle,
    subject: evidence.subject ?? '',
    setVersion: evidence.version ?? null,
    cardId: evidence.cardId ?? report.cardId ?? null,
    cardPrompt: evidence.cardPrompt ?? null,
    cardAnswer: evidence.cardAnswer ?? null,
    reason: report.reason,
    note: report.note ?? '',
    status: report.status,
    createdAt: report.createdAt,
    resolvedAt: report.resolvedAt ?? null,
    evidence: { ...evidence, cardId: evidence.cardId ?? report.cardId ?? null },
    disclaimer: REPORT_DISCLAIMER,
  };
  // Teachers moderate content, not people. Only an administrator (or the
  // reporter looking at their own report) receives reporter identity.
  if (viewer?.role === 'admin' || viewer?.id === report.reporterId) {
    dto.reporter = publicUser(store.get('users', report.reporterId));
  }
  return dto;
}

function canModerateSet(store, user, set) {
  if (!user?.verified) return false;
  if (user.role === 'admin') return true;
  if (user.role !== 'teacher') return false;
  if (!set.classId) return set.ownerId === user.id;
  const classroom = store.get('classes', set.classId);
  return Boolean(classroom && !classroom.archived && classroom.teacherId === user.id);
}

function challengeExpiresAt(challenge) {
  if (challenge.expiresAt) return challenge.expiresAt;
  const created = Date.parse(challenge.createdAt);
  if (!Number.isFinite(created)) return null;
  return new Date(created + CHALLENGE_TTL_MS).toISOString();
}

/** Persist the terminal state of an abandoned challenge on first discovery. */
function expireChallenge(store, challenge, nowMs = Date.now()) {
  if (challenge.status !== 'pending' && challenge.status !== 'active') return challenge;
  const expiresAt = challengeExpiresAt(challenge);
  if (!expiresAt || Date.parse(expiresAt) > nowMs) return challenge;
  const updated = {
    ...challenge,
    expiresAt,
    status: 'expired',
    expiredAt: now(),
    updatedAt: now(),
  };
  store.put('challenges', updated);
  return updated;
}

function expireStaleChallenges(store) {
  const nowMs = Date.now();
  for (const challenge of store.list('challenges')) expireChallenge(store, challenge, nowMs);
}

function challengeById(store, challengeId) {
  const challenge = store.get('challenges', challengeId);
  if (!challenge) throw fail(404, 'Challenge not found.');
  return expireChallenge(store, challenge);
}

function requireChallengeStudent(user) {
  if (user?.role !== 'student' || !user.verified) {
    throw fail(403, 'Challenges are available to approved students only.');
  }
}

function requireChallengeAccess(store, user, challenge, { requirePeers = true } = {}) {
  if (challenge.creatorId !== user.id && challenge.opponentId !== user.id) {
    throw fail(403, 'You are not part of this challenge.');
  }
  const creator = store.get('users', challenge.creatorId);
  const opponent = store.get('users', challenge.opponentId);
  if (requirePeers && !arePeers(store, creator, opponent)) {
    throw fail(403, 'Challenges require a mutual peer connection.');
  }
  const set = store.get('sets', challenge.setId);
  if (!set) throw fail(404, 'The study set for this challenge is no longer available.');
  const creatorAccess = setAccess(store, creator, set);
  const opponentAccess = setAccess(store, opponent, set);
  if (!creatorAccess.view || !opponentAccess.view) {
    throw fail(403, 'Both students need access to the study set.');
  }
  return { set, creator, opponent };
}

function challengeDTO(store, challenge, viewerId) {
  const creator = store.get('users', challenge.creatorId);
  const opponent = store.get('users', challenge.opponentId);
  const opponentId = challenge.creatorId === viewerId ? challenge.opponentId : challenge.creatorId;
  const own = challenge.responses?.[viewerId] ?? null;
  const other = challenge.responses?.[opponentId] ?? null;
  const completed = challenge.status === 'completed';
  const set = store.get('sets', challenge.setId);
  const scores = {
    [challenge.creatorId]: challenge.responses?.[challenge.creatorId]?.correct ?? null,
    [challenge.opponentId]: challenge.responses?.[challenge.opponentId]?.correct ?? null,
  };
  return {
    id: challenge.id,
    setId: challenge.setId,
    set: set
      ? {
          id: set.id,
          title: challenge.setTitle ?? set.title,
          subject: set.subject,
          version: challenge.setVersion ?? set.version ?? 1,
        }
      : { id: challenge.setId, title: challenge.setTitle ?? 'Study set', subject: '', version: challenge.setVersion ?? 1 },
    status: challenge.status,
    creator: publicUser(creator),
    opponent: publicUser(opponent),
    questionCount: challenge.questions.length,
    total: challenge.questions.length,
    questions: publicQuestions(challenge.questions),
    createdAt: challenge.createdAt,
    expiresAt: challengeExpiresAt(challenge),
    acceptedAt: challenge.acceptedAt ?? null,
    completedAt: challenge.completedAt ?? null,
    expiredAt: challenge.expiredAt ?? null,
    cancelledAt: challenge.cancelledAt ?? null,
    cancelReason: challenge.cancelReason ?? null,
    yourResponse: own
      ? {
          correct: own.correct,
          total: own.total,
          submittedAt: own.submittedAt,
          results: own.results,
          scorePercent: own.total ? Math.round((own.correct / own.total) * 100) : 0,
        }
      : null,
    opponentSubmitted: Boolean(other),
    // Opponent's score is revealed only once both students have submitted.
    opponentScore: completed ? { correct: other?.correct ?? 0, total: other?.total ?? challenge.questions.length } : null,
    result: completed
      ? {
          winnerId: challenge.winnerId ?? null,
          tied: !challenge.winnerId,
          scores,
        }
      : null,
    // Deliberately explicit: this is turn-taking practice, not a live match.
    mode: 'async',
    live: false,
    notice: 'Not a live match. Each student answers on their own time; scores appear after both submit.',
    disclaimer: PRACTICE_DISCLAIMER,
  };
}

function findUserName(store, username) {
  const wanted = username.toLowerCase();
  return store.list('users').find((candidate) => String(candidate.username).toLowerCase() === wanted) || null;
}

function resolvePeer(store, user, body) {
  const peerId = body?.peerId ?? body?.opponentId;
  const username = body?.username ?? body?.peerUsername;
  let peer = null;
  if (peerId !== undefined && peerId !== null && peerId !== '') {
    peer = store.get('users', str(peerId, 200));
  } else if (username !== undefined) {
    peer = findUserName(store, str(username, 80));
  } else {
    throw fail(400, 'Choose a classmate by username or id.');
  }
  if (!peer) throw fail(404, 'That classmate was not found.');
  if (peer.id === user.id) throw fail(400, 'You cannot challenge yourself.');
  return peer;
}

export function registerStudy(router) {
  // ---------------------------------------------------------------- sets

  router.get('/api/sets', ({ store, user, query }) => {
    if (user.role === 'parent') {
      const childId = optionalId(query?.childId);
      // A family view is explicit. Without it, parents use their own personal
      // sets exactly like students and teachers.
      if (childId) return { items: familySets(store, user, childId) };
    }
    return { items: accessibleSets(store, user) };
  });

  router.post('/api/sets', ({ store, user, body }) => {
    if (!SHARE_ROLES.includes(user.role)) {
      throw fail(403, 'Personal study sets are available to students, teachers and parents.');
    }
    const title = str(body?.title, 120);
    const subject = str(body?.subject, 60, false);
    const sourceText = optionalText(body?.sourceText);
    const cards = cleanCards(body?.cards);
    const classId = optionalId(body?.classId);
    if (classId) {
      requireVerified(user, ['teacher']);
      const classroom = classAccess(store, user, classId, true);
      if (classroom.archived) throw fail(400, 'That class is archived.');
    }
    const stamp = now();
    const set = {
      id: id(),
      ownerId: user.id,
      classId,
      title,
      subject,
      sourceText,
      cards,
      published: false,
      version: 1,
      versions: [],
      createdAt: stamp,
      updatedAt: stamp,
      publishedAt: null,
    };
    store.put('sets', set);
    return { item: setDTO(store, set, setAccess(store, user, set), user.id, { detail: true }) };
  });

  router.get('/api/sets/:id', ({ store, user, params, query }) => {
    const set = setById(store, params.id);
    // Direct access covers owners and legitimate shares, including a parent's
    // own personal work. A family view is only a fallback for a linked child.
    const access = setAccess(store, user, set);
    if (access.view) {
      return { item: setDTO(store, set, access, user.id, { detail: true }) };
    }
    if (user.role === 'parent') {
      const childId = optionalId(query?.childId);
      if (!childId) throw fail(403, 'Parents can only view a linked child\'s practice sets.');
      const visible = familySets(store, user, childId).find((item) => item.id === set.id);
      if (!visible) throw fail(403, 'That study set is not shared with your linked child.');
      return { item: visible };
    }
    throw fail(403, 'You do not have access to this study set.');
  });

  router.patch('/api/sets/:id', ({ store, user, params, body }) => {
    const { set, access } = requireSetEdit(store, user, params.id);
    if (body?.classId !== undefined) {
      throw fail(400, 'A study set cannot be moved to another class.');
    }
    if (body?.published !== undefined) {
      throw fail(400, 'Use the publish action to change a class set\'s release state.');
    }
    const nextTitle = body?.title === undefined ? set.title : str(body.title, 120);
    const nextSubject = body?.subject === undefined ? set.subject : str(body.subject, 60, false);
    const nextSource = body?.sourceText === undefined ? set.sourceText ?? '' : optionalText(body.sourceText);
    const nextCards = body?.cards === undefined ? set.cards : cleanCards(body.cards);
    const contentChanged =
      nextTitle !== set.title ||
      nextSubject !== set.subject ||
      nextSource !== (set.sourceText ?? '') ||
      JSON.stringify(nextCards) !== JSON.stringify(set.cards);
    if (!contentChanged) {
      return { item: setDTO(store, set, access, user.id, { detail: true }) };
    }
    const versions = [...(set.versions ?? []), snapshot(set)].slice(-MAX_VERSIONS);
    const reviewRequired = Boolean(set.classId && set.published);
    const updated = {
      ...set,
      title: nextTitle,
      subject: nextSubject,
      sourceText: nextSource,
      cards: nextCards,
      versions,
      version: (set.version ?? 1) + 1,
      // A published class set is reviewed material. Any content edit pulls it
      // back to draft, so the class never sees an unreviewed answer change.
      published: reviewRequired ? false : Boolean(set.published),
      publishedAt: reviewRequired ? null : set.publishedAt ?? null,
      updatedAt: now(),
    };
    store.put('sets', updated);
    return { item: setDTO(store, updated, access, user.id, { detail: true }) };
  });

  router.delete('/api/sets/:id', ({ store, user, params }) => {
    const { set, access } = requireSetView(store, user, params.id);
    if (access.via !== 'owner') throw fail(403, 'Only the owner can delete this study set.');
    if (set.classId && !classSetControlledBy(store, user, set)) {
      throw fail(403, 'Only the verified owner teacher can delete this class study set.');
    }
    const unresolvedReport = store
      .list('setReports')
      .some((report) => report.setId === set.id && report.status === 'open');
    if (unresolvedReport) {
      throw fail(409, 'Resolve or dismiss open student reports before deleting this set.');
    }
    store.tx(() => {
      // Open challenges keep their immutable question snapshot but no longer
      // lock the set for deletion. Both participants can still read the
      // terminal record; answers/acceptance stop because the set is gone.
      for (const challenge of store.list('challenges')) {
        if (challenge.setId !== set.id) continue;
        if (challenge.status !== 'pending' && challenge.status !== 'active') continue;
        store.put('challenges', {
          ...challenge,
          status: 'cancelled',
          cancelledAt: now(),
          cancelledBy: user.id,
          cancelReason: 'set_deleted',
          updatedAt: now(),
        });
      }
      for (const share of store.list('setShares')) {
        if (share.setId === set.id) store.delete('setShares', share.id);
      }
      store.delete('sets', set.id);
    });
    return { ok: true };
  });

  router.post('/api/sets/:id/publish', ({ store, user, params, body }) => {
    const set = setById(store, params.id);
    if (set.ownerId !== user.id) throw fail(403, 'Only the owner teacher can publish this set.');
    requireVerified(user, ['teacher']);
    if (!set.classId) throw fail(400, 'Choose a class before publishing.');
    if (!classSetControlledBy(store, user, set)) {
      throw fail(403, 'Only the verified teacher who currently owns this class can publish it.');
    }
    const classroom = classAccess(store, user, set.classId, true);
    if (classroom.archived) throw fail(400, 'That class is archived.');
    if (typeof body?.published !== 'boolean') throw fail(400, 'Published must be true or false.');
    if (body.published) {
      const updated = { ...set, published: true, publishedAt: now(), updatedAt: now() };
      store.put('sets', updated);
      return { item: setDTO(store, updated, setAccess(store, user, updated), user.id, { detail: true }) };
    }
    const updated = { ...set, published: false, publishedAt: null, updatedAt: now() };
    store.put('sets', updated);
    return { item: setDTO(store, updated, setAccess(store, user, updated), user.id, { detail: true }) };
  });

  // --------------------------------------------------------------- shares

  router.get('/api/sets/:id/shares', ({ store, user, params }) => {
    const set = setById(store, params.id);
    if (set.ownerId !== user.id) throw fail(403, 'Only the owner can see who a set is shared with.');
    if (set.classId && !classSetControlledBy(store, user, set)) {
      throw fail(403, 'Only the verified owner teacher can review this class set\'s shares.');
    }
    return { items: sharesFor(store, set.id) };
  });

  router.post('/api/sets/:id/shares', ({ store, user, params, body }) => {
    policyAllows(store, 'setSharing');
    const set = setById(store, params.id);
    if (set.ownerId !== user.id) throw fail(403, 'Only the owner can share this set.');
    requireVerified(user, ['student', 'teacher', 'parent']);
    if (set.classId) {
      if (!classSetControlledBy(store, user, set)) {
        throw fail(403, 'Only the verified owner teacher can share this class set.');
      }
      if (!set.published) throw fail(409, 'Publish this class set before sharing it.');
    }
    const permission = oneOf(body?.permission, ['view', 'edit']);
    if (set.classId && permission === 'edit') {
      throw fail(400, 'Published class material is view-only when shared; edits stay with the owner teacher.');
    }
    const target = body?.userId
      ? store.get('users', str(body.userId, 200))
      : findUserName(store, str(body?.username, 80));
    if (!target) throw fail(404, 'That person was not found.');
    if (target.id === user.id) throw fail(400, 'You already own this set.');
    if (!SHARE_ROLES.includes(target.role)) {
      throw fail(403, 'Study sets can only be shared with verified students, teachers or parents.');
    }
    if (!target.verified) {
      throw fail(403, 'Sharing requires a verified account for the recipient.');
    }
    if (!sharingRelationship(store, user, target, set)) {
      throw fail(403, 'You can only share with a current peer, pupil, linked child or verified adult peer.');
    }
    if (set.classId && !isClassMember(store, target, set.classId)) {
      throw fail(403, 'Class study sets can only be shared with members of that class.');
    }
    const shareId = `${set.id}:${target.id}`;
    const existing = store.get('setShares', shareId);
    const share = {
      id: shareId,
      setId: set.id,
      userId: target.id,
      permission,
      sharedBy: user.id,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    store.put('setShares', share);
    return { item: { userId: target.id, permission, user: publicUser(target), createdAt: share.createdAt } };
  });

  router.delete('/api/sets/:id/shares/:userId', ({ store, user, params }) => {
    const set = setById(store, params.id);
    if (set.ownerId !== user.id) throw fail(403, 'Only the owner can change sharing.');
    if (set.classId && !classSetControlledBy(store, user, set)) {
      throw fail(403, 'Only the verified owner teacher can change this class set\'s shares.');
    }
    const share = store.get('setShares', `${set.id}:${params.userId}`);
    if (!share) throw fail(404, 'That share was not found.');
    store.delete('setShares', share.id);
    return { ok: true };
  });

  // --------------------------------------------------------------- reports

  router.post('/api/sets/:id/reports', ({ store, user, params, body }) => {
    const { set, access } = requireSetView(store, user, params.id);
    if (user.role !== 'student' || !isApprovedStudent(store, user)) {
      throw fail(403, 'Only approved students can report a practice issue.');
    }
    if (access.via === 'owner') throw fail(400, 'You own this set; edit it instead of reporting it.');
    const released = set.published || access.via === 'shared';
    if (!released) throw fail(403, 'Reports apply only to shared or published practice material.');
    const reason = oneOf(body?.reason, ['wrong_answer', 'unclear', 'typo', 'other']);
    const note = optionalText(body?.note, 1000);
    const cardId = optionalId(body?.cardId);
    const card = cardId ? (set.cards || []).find((item) => item.id === cardId) : null;
    if (cardId && !card) {
      throw fail(400, 'That card is not part of this set.');
    }
    const existing = store.list('setReports').find(
      (report) =>
        report.setId === set.id &&
        report.reporterId === user.id &&
        (report.cardId ?? null) === cardId &&
        report.status === 'open'
    );
    if (existing) return { item: reportDTO(store, existing, user), duplicate: true };
    const report = {
      id: id(),
      setId: set.id,
      cardId,
      reporterId: user.id,
      reason,
      note,
      // Immutable at report time: later edits, unpublishing or even deletion of
      // the set cannot rewrite what the student reported.
      setTitle: set.title,
      subject: set.subject,
      setVersion: set.version ?? 1,
      cardPrompt: card?.prompt ?? null,
      cardAnswer: card?.answer ?? null,
      evidence: {
        setId: set.id,
        classId: set.classId ?? null,
        ownerId: set.ownerId,
        setTitle: set.title,
        subject: set.subject,
        version: set.version ?? 1,
        cardId: cardId ?? null,
        cardPrompt: card?.prompt ?? null,
        cardAnswer: card?.answer ?? null,
        cardCount: (set.cards || []).length,
        cards: (set.cards || []).slice(0, 3).map((item) => ({
          prompt: String(item?.prompt ?? '').slice(0, 300),
          answer: String(item?.answer ?? '').slice(0, 300),
        })),
      },
      status: 'open',
      createdAt: now(),
      resolvedAt: null,
      resolvedBy: null,
    };
    store.put('setReports', report);
    return { item: reportDTO(store, report, user) };
  });

  router.get('/api/sets/:id/reports', ({ store, user, params, query }) => {
    const set = setById(store, params.id);
    if (!canModerateSet(store, user, set)) {
      throw fail(403, 'Only the class teacher or an administrator can review reports.');
    }
    const status = query?.status ? oneOf(query.status, ['open', 'resolved', 'dismissed']) : null;
    const items = store
      .list('setReports')
      .filter((report) => report.setId === set.id && (!status || report.status === status))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .map((report) => reportDTO(store, report, user));
    return { items, disclaimer: REPORT_DISCLAIMER };
  });

  router.patch('/api/sets/:id/reports/:reportId', ({ store, user, params, body }) => {
    const set = setById(store, params.id);
    if (!canModerateSet(store, user, set)) {
      throw fail(403, 'Only the class teacher or an administrator can resolve reports.');
    }
    const report = store.get('setReports', params.reportId);
    if (!report || report.setId !== set.id) throw fail(404, 'Report not found.');
    const status = oneOf(body?.status, ['resolved', 'dismissed']);
    const updated = { ...report, status, resolvedAt: now(), resolvedBy: user.id };
    store.put('setReports', updated);
    return { item: reportDTO(store, updated, user) };
  });

  // -------------------------------------------------------------- practice

  router.post('/api/sets/:id/practice', ({ store, user, params, body }) => {
    const { set } = requireSetView(store, user, params.id);
    const requestedMode = oneOf(body?.mode, ['flashcards', 'flashcard', 'quiz']);
    const mode = requestedMode === 'flashcard' ? 'flashcards' : requestedMode;
    if (mode === 'flashcards') {
      return {
        item: {
          mode,
          setId: set.id,
          title: set.title,
          version: set.version ?? 1,
          cards: cloneCards(set.cards),
          disclaimer: PRACTICE_DISCLAIMER,
        },
      };
    }
    const count = intBetween(body?.count, 1, 50, Math.min(10, set.cards.length));
    const questions = buildQuestions(set.cards, count);
    const attempt = {
      id: id(),
      userId: user.id,
      setId: set.id,
      classId: eventClassId(store, user, set),
      setVersion: set.version ?? 1,
      mode: 'quiz',
      questions,
      createdAt: now(),
      completedAt: null,
      results: null,
    };
    store.put('practiceAttempts', attempt);
    return {
      item: {
        attemptId: attempt.id,
        mode,
        setId: set.id,
        title: set.title,
        total: questions.length,
        questions: publicQuestions(questions),
        disclaimer: PRACTICE_DISCLAIMER,
      },
    };
  });

  // One-question-at-a-time checking for the approved practice quiz (design 05).
  // The first check of a question is final and is reused by submit, so seeing
  // the key can never be followed by a corrected answer.
  function openAttempt(store, user, attemptId) {
    const attempt = store.get('practiceAttempts', attemptId);
    if (!attempt) throw fail(404, 'Practice attempt not found.');
    if (attempt.userId !== user.id) throw fail(403, 'This practice attempt belongs to someone else.');
    requireSetView(store, user, attempt.setId);
    if (attempt.completedAt) throw fail(409, 'This practice attempt was already completed.');
    return attempt;
  }
  function findQuestion(attempt, questionId) {
    const question = attempt.questions.find((q) => q.id === questionId);
    if (!question) throw fail(404, 'Question not found in this attempt.');
    return question;
  }
  router.post('/api/practice/:attemptId/check', ({ store, user, params, body }) => store.tx(() => {
    const attempt = openAttempt(store, user, params.attemptId);
    const question = findQuestion(attempt, body?.questionId);
    const answer = body?.answer;
    if (typeof answer !== 'string' || !answer.trim()) throw fail(400, 'Choose or type an answer first.');
    if (answer.length > 2000) throw fail(400, 'An answer is too long.');
    const checked = { ...(attempt.checked ?? {}) };
    if (checked[question.id] !== undefined && checked[question.id] !== answer) {
      throw fail(409, 'This question was already checked. Your first answer stands.');
    }
    checked[question.id] = answer;
    store.put('practiceAttempts', { ...attempt, checked });
    return { item: { questionId: question.id, yourAnswer: answer, correctAnswer: question.answer, correct: answerMatches(answer, question.answer) } };
  }));
  router.post('/api/practice/:attemptId/hint', ({ store, user, params, body }) => store.tx(() => {
    const attempt = openAttempt(store, user, params.attemptId);
    const question = findQuestion(attempt, body?.questionId);
    const display = displayAnswer(question.answer);
    const words = display.split(/\s+/).filter(Boolean);
    const hints = [...new Set([...(attempt.hints ?? []), question.id])];
    store.put('practiceAttempts', { ...attempt, hints });
    return { item: { questionId: question.id, hint: `Starts with “${display.slice(0, 1)}” · ${words.length} word${words.length === 1 ? '' : 's'}`, hintsUsed: hints.length } };
  }));

  router.post('/api/practice/:attemptId/submit', ({ store, user, params, body }) => {
    const attempt = store.get('practiceAttempts', params.attemptId);
    if (!attempt) throw fail(404, 'Practice attempt not found.');
    if (attempt.userId !== user.id) throw fail(403, 'This practice attempt belongs to someone else.');
    const { set } = requireSetView(store, user, attempt.setId);
    if (attempt.completedAt) throw fail(409, 'This practice attempt was already completed.');
    const cleaned = { ...readAnswers(body, attempt.questions), ...(attempt.checked ?? {}) };
    const scored = grade(attempt.questions, cleaned);
    const completedAt = now();
    const updated = { ...attempt, answers: cleaned, results: scored.results, correct: scored.correct, completedAt };
    store.put('practiceAttempts', updated);
    recordPracticeEvent(store, {
      eventId: `practice:${attempt.id}`,
      userId: user.id,
      setId: attempt.setId,
      classId: attempt.classId ?? eventClassId(store, user, set),
      correct: scored.correct,
      total: scored.total,
      source: 'practice',
      attemptId: attempt.id,
    });
    return {
      item: {
        attemptId: attempt.id,
        setId: attempt.setId,
        score: {
          correct: scored.correct,
          total: scored.total,
          percent: scored.total ? Math.round((scored.correct / scored.total) * 100) : 0,
        },
        results: scored.results,
        hintsUsed: (attempt.hints ?? []).length,
        completedAt,
        disclaimer: PRACTICE_DISCLAIMER,
      },
    };
  });

  router.get('/api/practice', ({ store, user, query }) => {
    const setId = optionalId(query?.setId);
    let targetId = user.id;
    let visibleSetIds = null;
    if (query?.childId) {
      const childId = optionalId(query.childId);
      const family = familyVisibleSets(store, user, childId);
      targetId = family.child.id;
      visibleSetIds = new Set(family.sets.map((set) => set.id));
    }
    const events = store
      .list('practiceEvents')
      .filter((event) => event.userId === targetId)
      .filter((event) => !setId || event.setId === setId)
      // A parent's history follows current access: a revoked share, removed
      // class membership or deleted set removes its old events immediately.
      .filter((event) => !visibleSetIds || visibleSetIds.has(event.setId))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const correct = events.reduce((sum, event) => sum + event.correct, 0);
    const total = events.reduce((sum, event) => sum + event.total, 0);
    return {
      items: events,
      summary: {
        attempts: events.length,
        correct,
        total,
        accuracy: total ? Math.round((correct / total) * 100) : 0,
      },
      disclaimer: PRACTICE_DISCLAIMER,
    };
  });

  // ------------------------------------------------------------ challenges

  router.post('/api/challenges', ({ store, user, body }) => {
    policyAllows(store, 'headToHead');
    requireChallengeStudent(user);
    if (!isApprovedStudent(store, user)) {
      throw fail(403, 'Your class membership must be approved before you can challenge a classmate.');
    }
    expireStaleChallenges(store);
    const peer = resolvePeer(store, user, body);
    if (!arePeers(store, user, peer)) {
      throw fail(403, 'Challenges require a mutually accepted peer connection.');
    }
    const { set } = requireSetView(store, user, str(body?.setId, 200));
    const peerAccess = setAccess(store, peer, set);
    if (!peerAccess.view) {
      throw fail(403, 'Share the study set with this classmate before inviting them.');
    }
    const duplicate = store.list('challenges').some(
      (challenge) =>
        challenge.setId === set.id &&
        (challenge.status === 'pending' || challenge.status === 'active') &&
        ((challenge.creatorId === user.id && challenge.opponentId === peer.id) ||
          (challenge.creatorId === peer.id && challenge.opponentId === user.id))
    );
    if (duplicate) throw fail(409, 'You already have an open challenge with this classmate for this set.');
    const count = intBetween(body?.questionCount, 1, 30, Math.min(10, set.cards.length));
    const questions = buildQuestions(set.cards, count);
    const createdAt = now();
    const challenge = {
      id: id(),
      setId: set.id,
      classId: set.classId ?? null,
      setTitle: set.title,
      setVersion: set.version ?? 1,
      creatorId: user.id,
      opponentId: peer.id,
      status: 'pending',
      questions,
      responses: {},
      createdAt,
      expiresAt: new Date(Date.parse(createdAt) + CHALLENGE_TTL_MS).toISOString(),
      updatedAt: createdAt,
      acceptedAt: null,
      completedAt: null,
      winnerId: null,
    };
    store.put('challenges', challenge);
    return { item: challengeDTO(store, challenge, user.id) };
  });

  router.get('/api/challenges', ({ store, user, query }) => {
    requireChallengeStudent(user);
    expireStaleChallenges(store);
    const box = query?.box ? oneOf(query.box, ['incoming', 'outgoing', 'all']) : 'all';
    const status = query?.status
      ? oneOf(query.status, ['pending', 'active', 'declined', 'cancelled', 'completed', 'expired'])
      : null;
    const items = store
      .list('challenges')
      .filter((challenge) => challenge.creatorId === user.id || challenge.opponentId === user.id)
      .filter((challenge) => (box === 'incoming' ? challenge.opponentId === user.id : true))
      .filter((challenge) => (box === 'outgoing' ? challenge.creatorId === user.id : true))
      .filter((challenge) => (status ? challenge.status === status : true))
      .filter((challenge) => {
        const creator = store.get('users', challenge.creatorId);
        const opponent = store.get('users', challenge.opponentId);
        if (!arePeers(store, creator, opponent)) return false;
        const set = store.get('sets', challenge.setId);
        if (!set) return false;
        return setAccess(store, creator, set).view && setAccess(store, opponent, set).view;
      })
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .map((challenge) => challengeDTO(store, challenge, user.id));
    return { items };
  });

  router.get('/api/challenges/:id', ({ store, user, params }) => {
    requireChallengeStudent(user);
    const challenge = challengeById(store, params.id);
    requireChallengeAccess(store, user, challenge);
    return { item: challengeDTO(store, challenge, user.id) };
  });

  router.post('/api/challenges/:id/accept', ({ store, user, params }) => {
    requireChallengeStudent(user);
    const challenge = challengeById(store, params.id);
    if (challenge.opponentId !== user.id) throw fail(403, 'Only the invited classmate can accept this challenge.');
    requireChallengeAccess(store, user, challenge);
    if (challenge.status !== 'pending') throw fail(409, 'This challenge is not waiting for an answer.');
    const updated = { ...challenge, status: 'active', acceptedAt: now(), updatedAt: now() };
    store.put('challenges', updated);
    return { item: challengeDTO(store, updated, user.id) };
  });

  router.post('/api/challenges/:id/decline', ({ store, user, params }) => {
    requireChallengeStudent(user);
    const challenge = challengeById(store, params.id);
    if (challenge.opponentId !== user.id) throw fail(403, 'Only the invited classmate can decline this challenge.');
    requireChallengeAccess(store, user, challenge);
    if (challenge.status !== 'pending') throw fail(409, 'This challenge is no longer pending.');
    const updated = { ...challenge, status: 'declined', updatedAt: now() };
    store.put('challenges', updated);
    return { item: challengeDTO(store, updated, user.id) };
  });

  router.post('/api/challenges/:id/cancel', ({ store, user, params }) => {
    requireChallengeStudent(user);
    const challenge = challengeById(store, params.id);
    if (challenge.creatorId !== user.id) throw fail(403, 'Only the creator can cancel this challenge.');
    // Cancellation is a safety/cleanup action. It intentionally does not
    // require the peer connection or set share to still exist.
    if (challenge.status !== 'pending' && challenge.status !== 'active') {
      throw fail(409, 'Only a pending or active challenge can be cancelled.');
    }
    const updated = {
      ...challenge,
      status: 'cancelled',
      cancelledAt: now(),
      cancelledBy: user.id,
      cancelReason: 'creator',
      updatedAt: now(),
    };
    store.put('challenges', updated);
    return { item: challengeDTO(store, updated, user.id) };
  });

  router.post('/api/challenges/:id/answers', ({ store, user, params, body }) => {
    requireChallengeStudent(user);
    const challenge = challengeById(store, params.id);
    requireChallengeAccess(store, user, challenge);
    if (challenge.status !== 'active') throw fail(409, 'This challenge is not ready for answers.');
    if (challenge.responses?.[user.id]) throw fail(409, 'You already submitted answers for this challenge.');
    const cleaned = readAnswers(body, challenge.questions);
    const scored = grade(challenge.questions, cleaned);
    const responses = {
      ...(challenge.responses ?? {}),
      [user.id]: {
        answers: cleaned,
        results: scored.results,
        correct: scored.correct,
        total: scored.total,
        submittedAt: now(),
      },
    };
    const bothSubmitted = Boolean(responses[challenge.creatorId] && responses[challenge.opponentId]);
    let winnerId = null;
    if (bothSubmitted) {
      const creatorScore = responses[challenge.creatorId].correct;
      const opponentScore = responses[challenge.opponentId].correct;
      if (creatorScore !== opponentScore) {
        winnerId = creatorScore > opponentScore ? challenge.creatorId : challenge.opponentId;
      }
    }
    const updated = {
      ...challenge,
      responses,
      status: bothSubmitted ? 'completed' : 'active',
      completedAt: bothSubmitted ? now() : null,
      winnerId,
      updatedAt: now(),
    };
    store.put('challenges', updated);
    const set = store.get('sets', challenge.setId);
    recordPracticeEvent(store, {
      eventId: `challenge:${challenge.id}:${user.id}`,
      userId: user.id,
      setId: challenge.setId,
      classId: set ? eventClassId(store, user, set) : null,
      correct: scored.correct,
      total: scored.total,
      source: 'challenge',
      challengeId: challenge.id,
    });
    return { item: challengeDTO(store, updated, user.id) };
  });
}
