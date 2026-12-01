import type {
  Concept,
  ConceptProgress,
  LearningProfile,
  QuizKind,
  SourcePage,
  StudyData,
  StudyDocument,
  StudySession,
  Subject,
  UpcomingTest,
} from '../types';
import type {DailyCheckIn} from '../checkins';
import type {TestRecap} from '../recaps';
import { VaultError } from './errors';
import {
  KDF_MAX_ITERATIONS,
  KDF_MIN_ITERATIONS,
  SALT_BYTES,
  IV_BYTES,
  fromBase64,
} from './crypto';

/**
 * Bounded, structural validation for everything crossing the storage boundary.
 *
 * Validation rebuilds clean objects from known fields (never trusts a cast), rejects
 * unexpected fields, prototype-polluting keys, non-finite numbers, oversized arrays and
 * strings, wrong enums, and broken cross-field invariants. Unknown fields are dropped by
 * construction only after being rejected, so future schema changes must bump schemaVersion.
 */

const DANGEROUS_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const LIMITS = {
  subjects: 200,
  documents: 1_000,
  pagesPerDocument: 2_000,
  totalPages: 20_000,
  concepts: 50_000,
  progress: 50_000,
  sessions: 50_000,
  tests: 5_000,
  profileList: 100,
  keywords: 100,
  sourcePageIds: 500,
  warnings: 100,
  options: 8,
  pairs: 50,
  sessionConcepts: 500,
  pageText: 2_000_000,
  totalText: 60_000_000,
  shortText: 300,
  mediumText: 2_000,
  longText: 20_000,
  icon: 100,
} as const;

function fail(path: string, reason: string): never {
  throw new VaultError('invalid-data', `Study data is invalid at ${path}: ${reason}.`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function object(value: unknown, path: string, keys: readonly string[], optionalKeys: readonly string[] = []): Record<string, unknown> {
  if (!isRecord(value)) fail(path, 'expected an object');
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) fail(path, 'unexpected prototype');
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) fail(`${path}.${key}`, 'forbidden key');
    if (!allowed.has(key)) fail(`${path}.${key}`, 'unexpected field');
  }
  for (const key of keys) {
    if (!optionalKeys.includes(key) && !Object.prototype.hasOwnProperty.call(value, key)) fail(`${path}.${key}`, 'missing');
  }
  return value;
}

function text(value: unknown, path: string, max: number, min = 0): string {
  if (typeof value !== 'string') fail(path, 'expected text');
  if (value.length < min) fail(path, 'is too short');
  if (value.length > max) fail(path, 'is too long');
  return value;
}

function id(value: unknown, path: string): string {
  const result = text(value, path, 128, 1);
  if (SAFE_ID.test(result) === false) fail(path, 'is not a valid identifier');
  return result;
}

function num(
  value: unknown,
  path: string,
  min: number,
  max: number,
  integer = false,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(path, 'expected a finite number');
  if (value < min || value > max) fail(path, 'is out of range');
  if (integer && !Number.isSafeInteger(value)) fail(path, 'expected an integer');
  return value;
}

function bool(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') fail(path, 'expected true or false');
  return value;
}

function oneOf<T extends string>(value: unknown, path: string, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) fail(path, 'unsupported value');
  return value as T;
}

function array(value: unknown, path: string, max: number): unknown[] {
  if (!Array.isArray(value)) fail(path, 'expected a list');
  if (value.length > max) fail(path, 'has too many entries');
  return value;
}

function textArray(value: unknown, path: string, maxItems: number, maxText: number): string[] {
  return array(value, path, maxItems).map((item, index) => text(item, `${path}[${index}]`, maxText));
}

function optionalText(value: unknown, path: string, max: number): string | undefined {
  return value === undefined ? undefined : text(value, path, max);
}

function optionalId(value: unknown, path: string): string | undefined {
  return value === undefined ? undefined : id(value, path);
}

const EXPLANATIONS = ['simple', 'balanced', 'detailed'] as const;
const REPEATS = ['often', 'normal', 'less'] as const;
const QUIZ_KINDS: readonly QuizKind[] = [
  'multiple-choice',
  'true-false',
  'fill-blank',
  'matching',
  'short-answer',
];
const DOCUMENT_KINDS = ['pdf', 'image', 'docx', 'pptx', 'text'] as const;
const CONCEPT_KINDS = ['definition', 'fact', 'formula', 'date'] as const;

const PROGRESS_KEYS = [
  'conceptId',
  'attempts',
  'correct',
  'streak',
  'difficulty',
  'dueAt',
  'lastSeen',
  'lastMistake',
] as const;

const PROFILE_KEYS = [
  'grade',
  'subjects',
  'challenges',
  'preferences',
  'explanation',
  'questionFormats',
  'studyMinutes',
  'goals',
  'language',
  'hintsFirst',
  'repeat',
  'onboarded',
] as const;

const DATA_KEYS = [
  'schemaVersion',
  'profile',
  'subjects',
  'documents',
  'concepts',
  'progress',
  'sessions',
  'tests',
  'cardsReviewed',
  'recaps',
  'checkIns',
] as const;

function validateProfile(value: unknown): LearningProfile {
  const raw = object(value, 'profile', PROFILE_KEYS);
  return {
    grade: text(raw.grade, 'profile.grade', 50),
    subjects: textArray(raw.subjects, 'profile.subjects', LIMITS.profileList, LIMITS.shortText),
    challenges: textArray(raw.challenges, 'profile.challenges', LIMITS.profileList, LIMITS.shortText),
    preferences: textArray(raw.preferences, 'profile.preferences', LIMITS.profileList, LIMITS.shortText),
    explanation: oneOf(raw.explanation, 'profile.explanation', EXPLANATIONS),
    questionFormats: array(raw.questionFormats, 'profile.questionFormats', QUIZ_KINDS.length).map(
      (item, index) => oneOf(item, `profile.questionFormats[${index}]`, QUIZ_KINDS),
    ),
    studyMinutes: num(raw.studyMinutes, 'profile.studyMinutes', 1, 1_440, true),
    goals: text(raw.goals, 'profile.goals', LIMITS.mediumText),
    language: text(raw.language, 'profile.language', 35, 2),
    hintsFirst: bool(raw.hintsFirst, 'profile.hintsFirst'),
    repeat: oneOf(raw.repeat, 'profile.repeat', REPEATS),
    onboarded: bool(raw.onboarded, 'profile.onboarded'),
  };
}

function validateSubject(value: unknown, index: number): Subject {
  const path = `subjects[${index}]`;
  const raw = object(value, path, ['id', 'name', 'color']);
  return {
    id: id(raw.id, `${path}.id`),
    name: text(raw.name, `${path}.name`, 100, 1),
    color: text(raw.color, `${path}.color`, 64, 1),
  };
}

function validatePage(value: unknown, path: string, documentId: string): SourcePage {
  const raw = object(value, path, ['id', 'documentId', 'number', 'label', 'text', 'confidence'], ['confidence']);
  const pageDocumentId = id(raw.documentId, `${path}.documentId`);
  if (pageDocumentId !== documentId) fail(`${path}.documentId`, 'does not match its document');
  return {
    id: id(raw.id, `${path}.id`),
    documentId: pageDocumentId,
    number: num(raw.number, `${path}.number`, 0, 1_000_000, true),
    label: text(raw.label, `${path}.label`, 200),
    text: text(raw.text, `${path}.text`, LIMITS.pageText),
    ...(raw.confidence === undefined
      ? {}
      : { confidence: num(raw.confidence, `${path}.confidence`, 0, 1) }),
  };
}

function validateDocument(value: unknown, index: number): StudyDocument {
  const path = `documents[${index}]`;
  const raw = object(value, path, [
    'id',
    'name',
    'kind',
    'subjectId',
    'pages',
    'createdAt',
    'warnings',
  ]);
  const documentId = id(raw.id, `${path}.id`);
  return {
    id: documentId,
    name: text(raw.name, `${path}.name`, LIMITS.shortText, 1),
    kind: oneOf(raw.kind, `${path}.kind`, DOCUMENT_KINDS),
    subjectId: id(raw.subjectId, `${path}.subjectId`),
    pages: array(raw.pages, `${path}.pages`, LIMITS.pagesPerDocument).map((page, pageIndex) =>
      validatePage(page, `${path}.pages[${pageIndex}]`, documentId),
    ),
    createdAt: num(raw.createdAt, `${path}.createdAt`, 0, 8.64e15, true),
    warnings: textArray(raw.warnings, `${path}.warnings`, LIMITS.warnings, LIMITS.mediumText),
  };
}

function validateConcept(value: unknown, index: number): Concept {
  const path = `concepts[${index}]`;
  const raw = object(value, path, [
    'id',
    'documentId',
    'subjectId',
    'title',
    'definition',
    'excerpt',
    'keywords',
    'sourcePageIds',
    'kind',
    'importance',
  ]);
  return {
    id: id(raw.id, `${path}.id`),
    documentId: id(raw.documentId, `${path}.documentId`),
    subjectId: id(raw.subjectId, `${path}.subjectId`),
    title: text(raw.title, `${path}.title`, LIMITS.shortText, 1),
    definition: text(raw.definition, `${path}.definition`, LIMITS.longText),
    excerpt: text(raw.excerpt, `${path}.excerpt`, LIMITS.longText),
    keywords: textArray(raw.keywords, `${path}.keywords`, LIMITS.keywords, 100),
    sourcePageIds: array(raw.sourcePageIds, `${path}.sourcePageIds`, LIMITS.sourcePageIds).map(
      (item, itemIndex) => id(item, `${path}.sourcePageIds[${itemIndex}]`),
    ),
    kind: oneOf(raw.kind, `${path}.kind`, CONCEPT_KINDS),
    importance: num(raw.importance, `${path}.importance`, 0, 10),
  };
}

function validateProgress(value: unknown, path: string): ConceptProgress {
  const raw = object(value, path, PROGRESS_KEYS, ['lastMistake']);
  const attempts = num(raw.attempts, `${path}.attempts`, 0, 1_000_000, true);
  const correct = num(raw.correct, `${path}.correct`, 0, attempts, true);
  return {
    conceptId: id(raw.conceptId, `${path}.conceptId`),
    attempts,
    correct,
    streak: num(raw.streak, `${path}.streak`, 0, 1_000_000, true),
    difficulty: num(raw.difficulty, `${path}.difficulty`, 0, 10),
    dueAt: num(raw.dueAt, `${path}.dueAt`, 0, 8.64e15, true),
    lastSeen: num(raw.lastSeen, `${path}.lastSeen`, 0, 8.64e15, true),
    ...(raw.lastMistake === undefined
      ? {}
      : { lastMistake: text(raw.lastMistake, `${path}.lastMistake`, LIMITS.mediumText) }),
  };
}

function validateProgressMap(value: unknown): Record<string, ConceptProgress> {
  if (!isRecord(value)) fail('progress', 'expected an object');
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    fail('progress', 'unexpected prototype');
  }
  const keys = Object.keys(value);
  if (keys.length > LIMITS.progress) fail('progress', 'has too many entries');
  const result: Record<string, ConceptProgress> = {};
  for (const key of keys) {
    if (DANGEROUS_KEYS.has(key)) fail(`progress.${key}`, 'forbidden key');
    if (SAFE_ID.test(key) === false) fail('progress', 'has an invalid concept key');
    const entry = validateProgress(value[key], `progress.${key}`);
    if (entry.conceptId !== key) fail(`progress.${key}`, 'conceptId does not match its key');
    result[key] = entry;
  }
  return result;
}

function validateSession(value: unknown, index: number): StudySession {
  const path = `sessions[${index}]`;
  const raw = object(value, path, [
    'id',
    'mode',
    'subjectId',
    'startedAt',
    'endedAt',
    'seconds',
    'attempted',
    'correct',
    'conceptIds',
  ], ['subjectId']);
  const startedAt = num(raw.startedAt, `${path}.startedAt`, 0, 8.64e15, true);
  const endedAt = num(raw.endedAt, `${path}.endedAt`, 0, 8.64e15, true);
  if (endedAt < startedAt) fail(`${path}.endedAt`, 'is before the start');
  const attempted = num(raw.attempted, `${path}.attempted`, 0, 1_000_000, true);
  return {
    id: id(raw.id, `${path}.id`),
    mode: text(raw.mode, `${path}.mode`, 100, 1),
    ...(raw.subjectId === undefined ? {} : { subjectId: optionalId(raw.subjectId, `${path}.subjectId`) }),
    startedAt,
    endedAt,
    seconds: num(raw.seconds, `${path}.seconds`, 0, 1_000_000_000, true),
    attempted,
    correct: num(raw.correct, `${path}.correct`, 0, attempted, true),
    conceptIds: array(raw.conceptIds, `${path}.conceptIds`, LIMITS.sessionConcepts).map(
      (item, itemIndex) => id(item, `${path}.conceptIds[${itemIndex}]`),
    ),
  };
}

function validateUpcomingTest(value: unknown, index: number): UpcomingTest {
  const path = `tests[${index}]`;
  const raw = object(value, path, ['id', 'title', 'subjectId', 'date']);
  return {
    id: id(raw.id, `${path}.id`),
    title: text(raw.title, `${path}.title`, LIMITS.shortText, 1),
    subjectId: id(raw.subjectId, `${path}.subjectId`),
    date: text(raw.date, `${path}.date`, 64, 4),
  };
}

function validateCheckIn(value:unknown,index:number):DailyCheckIn {
 const p=`checkIns[${index}]`;const r=object(value,p,['day','focus','minutes','updatedAt']);const day=text(r.day,`${p}.day`,10,10);
 if(!/^\d{4}-\d{2}-\d{2}$/.test(day))fail(p,'invalid date');const parsed=new Date(day+'T12:00:00Z');if(!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==day)fail(p,'invalid date');
 const minutes=num(r.minutes,`${p}.minutes`,5,60,true);if(![5,10,15,20,30,45,60].includes(minutes))fail(p,'unsupported study time');const focus=text(r.focus,`${p}.focus`,160,1);if(!focus.trim())fail(p,'empty study goal');
 return {day,focus,minutes,updatedAt:num(r.updatedAt,`${p}.updatedAt`,0,8.64e15,true)};
}
function validateRecap(value:unknown,index:number):TestRecap {
 const p=`recaps[${index}]`;const r=object(value,p,['id','title','subject','memory','notes','questions','createdAt']);
 const questions=array(r.questions,`${p}.questions`,60).map((value,i)=>{const path=`${p}.questions[${i}]`;const q=object(value,path,['id','prompt','answer','checked','options']);const answer=text(q.answer,`${path}.answer`,2000);const checked=bool(q.checked,`${path}.checked`);if(checked&&!answer.trim())fail(path,'an empty answer cannot be checked');return {id:id(q.id,`${path}.id`),prompt:text(q.prompt,`${path}.prompt`,2000,1),answer,checked,options:textArray(q.options,`${path}.options`,8,500)};});
 if(new Set(questions.map(q=>q.id)).size!==questions.length)fail(p,'duplicate question ids');
 return {id:id(r.id,`${p}.id`),title:text(r.title,`${p}.title`,120,1),subject:text(r.subject,`${p}.subject`,80),memory:text(r.memory,`${p}.memory`,20000),notes:textArray(r.notes,`${p}.notes`,200,2000),questions,createdAt:num(r.createdAt,`${p}.createdAt`,0,8.64e15,true)};
}

export function validateStudyData(value: unknown): StudyData {
  const raw = object(value, 'studyData', DATA_KEYS, ['recaps','checkIns']);
  const checkIns=raw.checkIns===undefined?undefined:array(raw.checkIns,'checkIns',366).map(validateCheckIn);
  if(checkIns&&new Set(checkIns.map(c=>c.day)).size!==checkIns.length)fail('checkIns','duplicate days');
  const recaps = raw.recaps === undefined ? undefined : array(raw.recaps, 'recaps', 100).map(validateRecap);
  if (recaps && new Set(recaps.map(r=>r.id)).size !== recaps.length) fail('recaps','contain a duplicate id');
  const schemaVersion = num(raw.schemaVersion, 'schemaVersion', 1, 1, true);
  const profile = validateProfile(raw.profile);
  const subjects = array(raw.subjects, 'subjects', LIMITS.subjects).map(validateSubject);
  const documents = array(raw.documents, 'documents', LIMITS.documents).map(validateDocument);
  const concepts = array(raw.concepts, 'concepts', LIMITS.concepts).map(validateConcept);
  const progress = validateProgressMap(raw.progress);
  const sessions = array(raw.sessions, 'sessions', LIMITS.sessions).map(validateSession);
  const tests = array(raw.tests, 'tests', LIMITS.tests).map(validateUpcomingTest);

  let totalPages = 0;
  let totalText = recaps?.reduce((sum,r)=>sum+r.memory.length+r.notes.join('').length+r.questions.reduce((s,q)=>s+q.prompt.length+q.answer.length+q.options.join('').length,0),0)??0;
  for (const document of documents) {
    totalPages += document.pages.length;
    for (const page of document.pages) totalText += page.text.length;
  }
  for (const concept of concepts) {
    totalText += concept.definition.length + concept.excerpt.length + concept.title.length;
  }
  if (totalPages > LIMITS.totalPages) fail('documents', 'contain too many pages');
  if (totalText > LIMITS.totalText) fail('studyData', 'contains too much text');

  const seen = new Set<string>();
  for (const subject of subjects) {
    if (seen.has(`subject:${subject.id}`)) fail('subjects', 'contain a duplicate id');
    seen.add(`subject:${subject.id}`);
  }
  for (const document of documents) {
    if (seen.has(`${document.id}`)) fail('documents', 'contain a duplicate id');
    seen.add(`${document.id}`);
    for (const page of document.pages) {
      if (seen.has(`${page.id}`)) fail('documents', 'contain a duplicate page id');
      seen.add(`${page.id}`);
    }
  }
  for (const concept of concepts) {
    if (seen.has(`${concept.id}`)) fail('concepts', 'contain a duplicate id');
    seen.add(`${concept.id}`);
  }
  for (const session of sessions) {
    if (seen.has(`session:${session.id}`)) fail('sessions', 'contain a duplicate id');
    seen.add(`session:${session.id}`);
  }
  for (const test of tests) {
    if (seen.has(`test:${test.id}`)) fail('tests', 'contain a duplicate id');
    seen.add(`test:${test.id}`);
  }

  return {
    schemaVersion: schemaVersion as 1,
    ...(recaps === undefined ? {} : {recaps}),
    ...(checkIns === undefined ? {} : {checkIns}),
    profile,
    subjects,
    documents,
    concepts,
    progress,
    sessions,
    tests,
    cardsReviewed: num(raw.cardsReviewed, 'cardsReviewed', 0, 1_000_000_000, true),
  };
}

export interface VaultEnvelope {
  format: 'study-desk-vault';
  envelopeVersion: 1;
  schemaVersion: 1;
  id: string;
  icon: string;
  updatedAt: number;
  salt: Uint8Array;
  iv: Uint8Array;
  ciphertext: Uint8Array;
  kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number };
}

const ENVELOPE_KEYS = [
  'format',
  'envelopeVersion',
  'schemaVersion',
  'id',
  'icon',
  'updatedAt',
  'salt',
  'iv',
  'ciphertext',
  'kdf',
] as const;

export const MAX_ENVELOPE_CHARS = 80_000_000;

/** Parses and validates the encrypted backup envelope without decrypting it. */
export function parseVaultEnvelope(json: unknown): VaultEnvelope {
  if (typeof json !== 'string') {
    throw new VaultError('invalid-import', 'Encrypted backup must be a JSON string.');
  }
  if (json.length > MAX_ENVELOPE_CHARS) {
    throw new VaultError('invalid-import', 'Encrypted backup is too large.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new VaultError('invalid-import', 'Encrypted backup is not valid JSON.');
  }
  if (!isRecord(parsed)) {
    throw new VaultError('invalid-import', 'Encrypted backup has an unexpected shape.');
  }
  if (parsed.format !== 'study-desk-vault') {
    throw new VaultError('invalid-import', 'This file is not a Study Desk encrypted backup.');
  }
  if (parsed.envelopeVersion !== 1 || parsed.schemaVersion !== 1) {
    throw new VaultError('unsupported-version', 'This encrypted backup version is not supported.');
  }
  const raw = object(parsed, 'backup', ENVELOPE_KEYS);
  const iterations = (() => {
    const kdf = object(raw.kdf, 'backup.kdf', ['name', 'hash', 'iterations']);
    if (kdf.name !== 'PBKDF2' || kdf.hash !== 'SHA-256') {
      throw new VaultError('unsupported-version', 'Unsupported backup key-derivation settings.');
    }
    const count = kdf.iterations;
    if (
      typeof count !== 'number' ||
      !Number.isInteger(count) ||
      count < KDF_MIN_ITERATIONS ||
      count > KDF_MAX_ITERATIONS
    ) {
      throw new VaultError('unsupported-version', 'Unsupported backup key-derivation settings.');
    }
    return count;
  })();
  const salt = fromBase64(raw.salt, 'salt');
  const iv = fromBase64(raw.iv, 'nonce');
  const ciphertext = fromBase64(raw.ciphertext, 'contents');
  if (salt.byteLength !== SALT_BYTES) {
    throw new VaultError('invalid-import', 'Encrypted backup salt has the wrong size.');
  }
  if (iv.byteLength !== IV_BYTES) {
    throw new VaultError('invalid-import', 'Encrypted backup nonce has the wrong size.');
  }
  if (ciphertext.byteLength <= 16) {
    throw new VaultError('invalid-import', 'Encrypted backup contents are too short.');
  }
  const updatedAt = num(raw.updatedAt, 'backup.updatedAt', 0, 8.64e15, true);
  return {
    format: 'study-desk-vault',
    envelopeVersion: 1,
    schemaVersion: 1,
    id: id(raw.id, 'backup.id'),
    icon: text(raw.icon, 'backup.icon', LIMITS.icon),
    updatedAt,
    salt,
    iv,
    ciphertext,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations },
  };
}
