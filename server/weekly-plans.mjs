/**
 * Teacher-reviewed weekly plans.
 *
 * Contract: WEEKLY-PLAN-IMPORT.md. This module deliberately accepts only typed,
 * already-reviewed plan items. It does not read OneNote files, PDFs, images or
 * drafts: extraction and review stay in the client, and no source-file endpoint
 * exists here.
 *
 * Publishing composes the existing domain writes:
 * - assignments become real class homework through homework.mjs validation;
 * - future extra-help items become real sessions through extra-help.mjs
 *   publish(), so RSVP/notices continue to work;
 * - assessments and topics stay plan-only, never invented homework;
 * - removed items are never deleted or cancelled. Their stable item-to-destination
 *   link is retained as history and the response returns an explicit warning.
 */
import { fail, now } from './utils.mjs';
import { isClassMember } from './access.mjs';
import {
  createClassAssignment,
  isValidDateOnly,
  updateClassAssignment
} from './homework.mjs';
import { publish as publishExtraHelp, validatePublishBody } from './extra-help.mjs';

export const WEEKLY_PLAN_LIST_LIMIT = 50;
export const WEEKLY_PLAN_MAX_ITEMS = 50;

const KINDS = new Set(['assignment', 'assessment', 'extra-help', 'topic']);
const ITEM_KEYS = Object.freeze([
  'id', 'kind', 'title', 'date', 'time', 'endTime', 'location', 'source'
]);
const SOURCE_KEYS = Object.freeze(['label', 'excerpt']);
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// --------------------------------------------------------------- validation

function assertExactKeys(value, required, optional, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw fail(400, `${label} must be an object.`);
  }
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw fail(400, `Unknown ${label} field: ${key}.`);
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) throw fail(400, `${label} field is required: ${key}.`);
  }
}

export function validateWeekStart(value) {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value) || !isValidDateOnly(value)) {
    throw fail(400, 'weekStart must be a real YYYY-MM-DD calendar date.');
  }
  const [year, month, day] = value.split('-').map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  if (weekday !== 1) throw fail(400, 'weekStart must be a Monday (YYYY-MM-DD).');
  return value;
}

function textField(value, max, label, { allowEmpty = false } = {}) {
  if (typeof value !== 'string') throw fail(400, `${label} must be text.`);
  const trimmed = value.trim();
  if (!trimmed && !allowEmpty) throw fail(400, `${label} cannot be empty.`);
  if (trimmed.length > max) throw fail(400, `${label} must be at most ${max} characters.`);
  return trimmed;
}

function excerptField(value, label) {
  if (typeof value !== 'string') throw fail(400, `${label} must be text.`);
  if (value.length > 1000) throw fail(400, `${label} must be at most 1000 characters.`);
  return value;
}

function optionalTime(value, label) {
  if (value === null) return null;
  if (typeof value !== 'string' || !TIME_PATTERN.test(value)) {
    throw fail(400, `${label} must be HH:mm (24-hour) or null.`);
  }
  return value;
}

function optionalDate(value, label) {
  if (value === null) return null;
  if (typeof value !== 'string' || !isValidDateOnly(value)) {
    throw fail(400, `${label} must be a real YYYY-MM-DD date or null.`);
  }
  return value;
}

function parseSource(value, label) {
  assertExactKeys(value, SOURCE_KEYS, [], `${label} source`);
  return {
    label: textField(value.label, 120, `${label} source label`),
    excerpt: excerptField(value.excerpt, `${label} source excerpt`)
  };
}

function parseItem(value, index) {
  const label = `Item ${index + 1}`;
  assertExactKeys(value, ITEM_KEYS, [], label);
  const itemId = textField(value.id, 80, `${label} id`);
  if (!KINDS.has(value.kind)) {
    throw fail(400, `${label} kind must be assignment, assessment, extra-help or topic.`);
  }
  const kind = value.kind;
  const title = textField(value.title, 120, `${label} title`);
  const date = optionalDate(value.date, `${label} date`);
  const time = optionalTime(value.time, `${label} time`);
  const endTime = optionalTime(value.endTime, `${label} endTime`);
  const location = textField(value.location, 160, `${label} location`, { allowEmpty: true });
  const source = parseSource(value.source, label);

  if (!date && (time || endTime)) {
    throw fail(400, `${label}: a time cannot be published without a date.`);
  }
  if (endTime && !time) {
    throw fail(400, `${label}: endTime requires a start time.`);
  }
  if ((kind === 'assignment' || kind === 'assessment') && !date) {
    throw fail(400, `${label}: ${kind} items need an explicit date. Unresolved items cannot be published.`);
  }
  if (kind === 'extra-help') {
    if (!date || !time || !endTime || !location) {
      throw fail(400,
        `${label}: extra-help items need a date, start time, end time and location before they can become a real session.`);
    }
    if (endTime <= time) {
      throw fail(400, `${label}: extra-help endTime must be later than its start time.`);
    }
  }
  return { id: itemId, kind, title, date, time, endTime, location, source };
}

function parseItems(value) {
  if (!Array.isArray(value)) throw fail(400, 'items must be a list.');
  if (value.length > WEEKLY_PLAN_MAX_ITEMS) {
    throw fail(400, `A weekly plan can contain at most ${WEEKLY_PLAN_MAX_ITEMS} items.`);
  }
  const items = value.map((entry, index) => parseItem(entry, index));
  const ids = new Set();
  for (const item of items) {
    if (ids.has(item.id)) throw fail(400, `Duplicate item id: ${item.id}.`);
    ids.add(item.id);
  }
  return items;
}

// ------------------------------------------------------------------- access

function currentClassroom(store, classId) {
  const classroom = store.get('classes', classId);
  if (!classroom) throw fail(404, 'Class not found.');
  return classroom;
}

function currentOwner(store, classroom) {
  const owner = store.get('users', classroom.teacherId);
  return owner && owner.role === 'teacher' && owner.verified ? owner : null;
}

function requireOwner(store, user, classId) {
  if (!user?.verified || user.role !== 'teacher') {
    throw fail(403, 'Only a verified class owner teacher can publish weekly plans.');
  }
  const classroom = currentClassroom(store, classId);
  if (classroom.teacherId !== user.id) {
    throw fail(403, 'Only the teacher who owns this class can publish weekly plans.');
  }
  if (classroom.archived) throw fail(409, 'This class is archived.');
  if (!currentOwner(store, classroom)) {
    throw fail(403, 'This class does not have an active verified owner.');
  }
  return classroom;
}

function canReadClassPlan(store, user, classroom) {
  if (!user?.verified || !classroom || classroom.archived) return false;
  if (!currentOwner(store, classroom)) return false;
  if (user.role === 'teacher') return classroom.teacherId === user.id;
  if (user.role === 'student') {
    return classroom.campus === user.campus && isClassMember(store, user, classroom.id);
  }
  return false;
}

function requireReader(store, user, classId) {
  const classroom = currentClassroom(store, classId);
  if (!canReadClassPlan(store, user, classroom)) {
    throw fail(403, "You do not have access to this class's weekly plan.");
  }
  return classroom;
}

// --------------------------------------------------------------- projections

function planView(store, plan, { includeSource }) {
  const classroom = store.get('classes', plan.classId);
  return {
    classId: plan.classId,
    classTitle: classroom?.title ?? plan.classTitle ?? 'Class',
    weekStart: plan.weekStart,
    version: plan.version,
    publishedAt: plan.publishedAt,
    items: plan.items.map((item) => {
      const view = {
        id: item.id,
        kind: item.kind,
        title: item.title,
        date: item.date,
        time: item.time,
        endTime: item.endTime,
        location: item.location
      };
      if (item.assignmentId) view.assignmentId = item.assignmentId;
      if (item.extraHelpId) view.extraHelpId = item.extraHelpId;
      if (includeSource) view.source = { label: item.source.label, excerpt: item.source.excerpt };
      return view;
    })
  };
}

function summaryView(store, plan) {
  const classroom = store.get('classes', plan.classId);
  return {
    classId: plan.classId,
    classTitle: classroom?.title ?? plan.classTitle ?? 'Class',
    weekStart: plan.weekStart,
    version: plan.version,
    publishedAt: plan.publishedAt,
    itemCount: plan.items.length
  };
}

// ------------------------------------------------------------- link handling

function planIdFor(classId, weekStart) {
  return `${classId}:${weekStart}`;
}

function linkIdFor(classId, weekStart, itemId) {
  return `${classId}:${weekStart}:${itemId}`;
}

function snapshotOf(item) {
  return {
    title: item.title,
    date: item.date,
    time: item.time,
    endTime: item.endTime,
    location: item.location
  };
}

function sameSnapshot(snapshot, item) {
  return Boolean(snapshot)
    && snapshot.title === item.title
    && snapshot.date === item.date
    && snapshot.time === item.time
    && snapshot.endTime === item.endTime
    && snapshot.location === item.location;
}

function homeworkMatchesSnapshot(homework, snapshot) {
  return Boolean(homework && snapshot)
    && homework.title === snapshot.title
    && homework.dueDate === snapshot.date
    && (homework.dueTime ?? null) === (snapshot.time ?? null);
}

function samePlanItems(existingItems, items) {
  if (existingItems.length !== items.length) return false;
  return existingItems.every((left, index) => {
    const right = items[index];
    return left.id === right.id
      && left.kind === right.kind
      && left.title === right.title
      && left.date === right.date
      && left.time === right.time
      && left.endTime === right.endTime
      && left.location === right.location
      && left.source?.label === right.source.label
      && left.source?.excerpt === right.source.excerpt;
  });
}

function removalWarning(link) {
  if (link.kind === 'assignment') {
    return `"${link.snapshot.title}" was removed from this plan. This plan did not delete it; the Homework assignment was kept. Edit or delete it in Homework if that is intended.`;
  }
  return `"${link.snapshot.title}" was removed from this plan. This plan did not cancel it; the Extra help session was kept. Manage it in Extra help.`;
}

function newLink({ classroom, weekStart, item, version, stamp, assignmentId = null, extraHelpId = null }) {
  return {
    id: linkIdFor(classroom.id, weekStart, item.id),
    classId: classroom.id,
    weekStart,
    planId: planIdFor(classroom.id, weekStart),
    itemId: item.id,
    kind: item.kind,
    assignmentId,
    extraHelpId,
    snapshot: snapshotOf(item),
    active: true,
    createdVersion: version,
    updatedVersion: version,
    createdAt: stamp,
    updatedAt: stamp,
    removedAt: null,
    removedVersion: null
  };
}

function reuseLink(link, version, stamp) {
  return {
    ...link,
    active: true,
    updatedVersion: version,
    updatedAt: stamp,
    removedAt: null,
    removedVersion: null
  };
}

function detachLink(link, version, stamp) {
  return {
    ...link,
    active: false,
    updatedVersion: version,
    updatedAt: stamp,
    removedAt: stamp,
    removedVersion: version
  };
}

// ---------------------------------------------------------------- publishing

/**
 * Publish one reviewed revision inside the caller's store.tx(). Every item and
 * every destination conflict is resolved before the first domain write, so a
 * mixed-invalid batch cannot create a partial assignment/session.
 */
export function publishPlan(store, teacher, classroom, weekStart, expectedVersion, items) {
  const currentClass = currentClassroom(store, classroom.id);
  if (currentClass.archived || currentClass.teacherId !== teacher.id || !currentOwner(store, currentClass)) {
    throw fail(403, 'Only the current verified class owner can publish this plan.');
  }

  const planId = planIdFor(classroom.id, weekStart);
  const existing = store.get('weeklyPlans', planId);
  const currentVersion = existing?.version ?? 0;
  if (expectedVersion !== currentVersion) {
    throw fail(409, existing
      ? `This weekly plan changed (current version ${currentVersion}). Reload it before saving.`
      : 'No plan has been published for this week yet. Publish with expectedVersion 0.');
  }
  if (existing && samePlanItems(existing.items, items)) {
    return { item: planView(store, existing, { includeSource: true }), warnings: [] };
  }

  const version = currentVersion + 1;
  const stamp = now();
  const existingLinks = store.list('weeklyPlanLinks').filter((link) => (
    link.classId === classroom.id && link.weekStart === weekStart
  ));
  const linkByItem = new Map(existingLinks.map((link) => [link.itemId, link]));
  const decisions = [];
  const warnings = [];
  const seen = new Set();

  for (const item of items) {
    const link = linkByItem.get(item.id);
    if (link && link.kind !== item.kind) {
      throw fail(409,
        `Item id "${item.id}" already belongs to a different kind of item. Use a new id so existing linked ${link.kind} records are not overwritten.`);
    }

    if (item.kind === 'assignment') {
      if (link?.assignmentId) {
        const homework = store.get('homework', link.assignmentId);
        if (!homework || homework.kind !== 'class' || homework.classId !== classroom.id) {
          throw fail(409,
            `The linked Homework assignment for "${item.title}" is missing. Remove this item or publish it with a new item id.`);
        }
        const changed = !sameSnapshot(link.snapshot, item);
        if (changed && !homeworkMatchesSnapshot(homework, link.snapshot)) {
          throw fail(409,
            `"${item.title}" was edited in Homework after it was published. Edit the existing assignment in Homework instead of overwriting it from the weekly plan.`);
        }
        decisions.push({ action: changed ? 'update-assignment' : 'reuse', item, link, homework });
      } else {
        decisions.push({ action: 'create-assignment', item });
      }
    } else if (item.kind === 'extra-help') {
      if (link?.extraHelpId) {
        const session = store.get('extraHelpSessions', link.extraHelpId);
        if (!session || session.classId !== classroom.id) {
          throw fail(409,
            `The linked Extra help session for "${item.title}" is missing. Remove this item or publish it with a new item id.`);
        }
        if (session.status !== 'scheduled') {
          throw fail(409,
            `The linked Extra help session for "${item.title}" is cancelled or no longer live. Edit it in Extra help, remove this item, or publish it with a new item id.`);
        }
        if (!sameSnapshot(link.snapshot, item)) {
          throw fail(409,
            `Changes to the linked Extra help session for "${item.title}" are not applied by plan import. Edit it in Extra help, or remove this item and publish a new one with a new id.`);
        }
        decisions.push({ action: 'reuse', item, link });
      } else {
        try {
          validatePublishBody({
            title: item.title,
            date: item.date,
            startTime: item.time,
            endTime: item.endTime,
            location: item.location
          });
        } catch (error) {
          throw fail(error.status ?? 400, `Extra-help item "${item.title}": ${error.message}`);
        }
        decisions.push({ action: 'create-extra-help', item });
      }
    } else {
      if (link && (link.assignmentId || link.extraHelpId)) {
        warnings.push(removalWarning(link));
        decisions.push({ action: 'detach', link });
      }
      decisions.push({ action: 'plain', item });
    }
    seen.add(item.id);
  }

  for (const link of existingLinks) {
    if (seen.has(link.itemId) || !link.active) continue;
    warnings.push(removalWarning(link));
    decisions.push({ action: 'detach', link });
  }

  const finalItems = [];
  for (const decision of decisions) {
    if (decision.action === 'create-assignment') {
      const homework = createClassAssignment(store, teacher, currentClass, {
        title: decision.item.title,
        subject: currentClass.subject ?? '',
        instructions: '',
        dueDate: decision.item.date,
        dueTime: decision.item.time
      });
      const item = { ...decision.item, assignmentId: homework.id };
      store.put('weeklyPlanLinks', newLink({
        classroom: currentClass,
        weekStart,
        item: decision.item,
        version,
        stamp,
        assignmentId: homework.id
      }));
      finalItems.push(item);
    } else if (decision.action === 'update-assignment') {
      const homework = updateClassAssignment(store, teacher, decision.homework, {
        title: decision.item.title,
        dueDate: decision.item.date,
        dueTime: decision.item.time
      });
      const link = {
        ...reuseLink(decision.link, version, stamp),
        snapshot: snapshotOf(decision.item)
      };
      store.put('weeklyPlanLinks', link);
      finalItems.push({ ...decision.item, assignmentId: homework.id });
    } else if (decision.action === 'create-extra-help') {
      const published = publishExtraHelp(store, teacher, currentClass, {
        title: decision.item.title,
        date: decision.item.date,
        startTime: decision.item.time,
        endTime: decision.item.endTime,
        location: decision.item.location
      });
      const sessionId = published.item.id;
      store.put('weeklyPlanLinks', newLink({
        classroom: currentClass,
        weekStart,
        item: decision.item,
        version,
        stamp,
        extraHelpId: sessionId
      }));
      finalItems.push({ ...decision.item, extraHelpId: sessionId });
    } else if (decision.action === 'reuse') {
      store.put('weeklyPlanLinks', reuseLink(decision.link, version, stamp));
      const linked = { ...decision.item };
      if (decision.link.assignmentId) linked.assignmentId = decision.link.assignmentId;
      if (decision.link.extraHelpId) linked.extraHelpId = decision.link.extraHelpId;
      finalItems.push(linked);
    } else if (decision.action === 'detach') {
      store.put('weeklyPlanLinks', detachLink(decision.link, version, stamp));
    } else {
      finalItems.push(decision.item);
    }
  }

  const plan = {
    id: planId,
    classId: currentClass.id,
    classTitle: currentClass.title ?? 'Class',
    weekStart,
    version,
    publishedAt: stamp,
    firstPublishedAt: existing?.firstPublishedAt ?? stamp,
    publishedBy: teacher.id,
    updatedAt: stamp,
    items: finalItems
  };
  store.put('weeklyPlans', plan);
  return { item: planView(store, plan, { includeSource: true }), warnings };
}

// -------------------------------------------------------------------- routes

export function registerWeeklyPlans(router) {
  router.get('/api/weekly-plans', ({ store, user }) => {
    if (!user?.verified || (user.role !== 'teacher' && user.role !== 'student')) {
      throw fail(403, 'Weekly plans are available to verified class owners and approved students.');
    }
    const items = [];
    for (const plan of store.list('weeklyPlans')) {
      const classroom = store.get('classes', plan.classId);
      if (!canReadClassPlan(store, user, classroom)) continue;
      items.push(summaryView(store, plan));
    }
    items.sort((left, right) => (
      String(right.weekStart).localeCompare(String(left.weekStart))
      || String(left.classTitle).localeCompare(String(right.classTitle))
      || String(left.classId).localeCompare(String(right.classId))
    ));
    const truncated = items.length > WEEKLY_PLAN_LIST_LIMIT;
    const result = { items: items.slice(0, WEEKLY_PLAN_LIST_LIMIT) };
    if (truncated) {
      result.truncated = true;
      result.limit = WEEKLY_PLAN_LIST_LIMIT;
    }
    return result;
  });

  router.get('/api/classes/:classId/weekly-plans/:weekStart', ({ store, user, params }) => {
    const weekStart = validateWeekStart(params.weekStart);
    const classroom = requireReader(store, user, params.classId);
    const plan = store.get('weeklyPlans', planIdFor(classroom.id, weekStart));
    if (!plan) return { item: null };
    const includeSource = user.role === 'teacher' && classroom.teacherId === user.id;
    return { item: planView(store, plan, { includeSource }) };
  });

  router.put('/api/classes/:classId/weekly-plans/:weekStart', ({ store, user, params, body }) => {
    const weekStart = validateWeekStart(params.weekStart);
    const classroom = requireOwner(store, user, params.classId);
    assertExactKeys(body, ['expectedVersion', 'reviewed', 'items'], [], 'weekly plan');
    if (body.reviewed !== true) {
      throw fail(400, 'Review and confirm this plan before publishing.');
    }
    if (!Number.isInteger(body.expectedVersion) || body.expectedVersion < 0) {
      throw fail(400, 'expectedVersion must be a non-negative integer. Use 0 for the first publish.');
    }
    const items = parseItems(body.items);
    return store.tx(() => publishPlan(store, user, classroom, weekStart, body.expectedVersion, items));
  });
}
