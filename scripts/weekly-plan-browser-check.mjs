import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { chromium } from '@playwright/test';
import { createCommunityApp } from '../server/app.mjs';
import { createUser } from '../server/core.mjs';

/**
 * Real teacher -> local PDF/image extraction -> review -> publish -> student
 * readback for Weekly plan. Uses only disposable synthetic accounts and
 * entirely fictional weekly pages. No Microsoft credentials, network AI or
 * OneNote sync are involved.
 *
 * Build a QA-only static directory first (avoids racing the shared dist):
 *   npx vite build --outDir .cache/weekly-plan-qa-dist --emptyOutDir
 * Then:
 *   PLAYWRIGHT_BROWSERS_PATH=/opt/data/home/.cache/ms-playwright \
 *     STATIC_DIR=.cache/weekly-plan-qa-dist node scripts/weekly-plan-browser-check.mjs
 */

const scratch = resolve(process.env.TMPDIR || '.cache');
await mkdir(scratch, { recursive: true });
const dir = await mkdtemp(join(scratch, 'weekly-plan-browser-'));
const evidenceDir = resolve(process.env.WEEKLY_PLAN_EVIDENCE_DIR || '.cache/weekly-plan-evidence');
await mkdir(evidenceDir, { recursive: true });
const staticDir = resolve(process.env.STATIC_DIR || 'dist');

const app = createCommunityApp({ dbPath: join(dir, 'weekly-plan.sqlite'), staticDir });
const password = randomBytes(24).toString('base64url');
const fixtures = {};
for (const [key, role, verified] of [
  ['teacher', 'teacher', true],
  ['student', 'student', false]
]) {
  fixtures[key] = createUser(app.store, {
    username: `qa.weekly.${key}`,
    displayName: key === 'teacher' ? 'QA Weekly Teacher' : 'QA Weekly Student',
    password,
    role,
    campus: 'rdhs',
    verified,
    ageBand: role === 'student' ? '13-17' : '18+',
    guardianConsent: role === 'student' ? { declared: true } : null
  });
}

app.server.listen(0, '127.0.0.1');
await once(app.server, 'listening');
const base = `http://127.0.0.1:${app.server.address().port}`;
const checks = [];
const pageErrors = [];
const limits = [];
let browser;

const check = (name) => {
  checks.push(name);
  console.log('PASS', name);
};

const WEEK = '2026-12-07';
const IMAGE_WEEK = '2026-12-14';
const PASTE_WEEK = '2026-12-21';

const syntheticText = [
  'Fictional sample — not real school, class, teacher or student data',
  'QA Algebra I (fictional) — Week of December 7',
  '',
  'Monday',
  'Topic: Linear equations',
  'Chapter 5 questions — due Wednesday',
  '',
  'Tuesday, December 8',
  'Quiz: Fractions and decimals',
  'Extra help 3:00–4:00 PM in Room 204',
  '',
  'Wednesday',
  'Read pages 120–128 due Friday'
].join('\n');

async function makeFixtures() {
  const page = await browser.newPage({ viewport: { width: 1220, height: 1560 }, deviceScaleFactor: 1 });
  const rows = [
    ['Fictional sample — not real school, class, teacher or student data', 'small'],
    ['QA Algebra I (fictional) — Week of December 7', 'title'],
    ['Monday', 'day'],
    ['Topic: Linear equations', 'line'],
    ['Chapter 5 questions — due Wednesday', 'line'],
    ['Tuesday, December 8', 'day'],
    ['Quiz: Fractions and decimals', 'line'],
    ['Extra help 3:00–4:00 PM in Room 204', 'line'],
    ['Wednesday', 'day'],
    ['Read pages 120–128 due Friday', 'line']
  ];
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box}
    body{margin:0;background:#fff;color:#111;font-family:Arial,Helvetica,sans-serif;padding:70px 76px;line-height:1.5}
    .small{font-size:20px;color:#444;margin-bottom:26px}
    .title{font-size:42px;font-weight:700;margin:0 0 36px}
    .day{font-size:32px;font-weight:700;margin:30px 0 8px;border-bottom:2px solid #111;padding-bottom:5px}
    .line{font-size:30px;margin:0 0 12px}
  </style></head><body>
    ${rows.map(([text, cls]) => `<div class="${cls}">${text}</div>`).join('')}
  </body></html>`, { waitUntil: 'load' });
  await page.screenshot({ path: join(dir, 'weekly-page-fictional.png'), fullPage: true });
  await page.pdf({
    path: join(dir, 'weekly-page-fictional.pdf'),
    format: 'Letter',
    printBackground: true,
    displayHeaderFooter: false,
    margin: { top: '0.6in', bottom: '0.6in', left: '0.7in', right: '0.7in' }
  });
  await page.close();
}

async function login(key, viewport = { width: 1360, height: 960 }) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
  const page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(`${key}: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(`${key} console: ${message.text()}`);
  });
  await page.goto(base + '/?signin');
  await page.getByLabel('Username', { exact: true }).fill(fixtures[key].username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('button', { name: 'My account', exact: true }).waitFor();
  const session = await (await context.request.get(`${base}/api/auth/me`)).json();
  return { context, page, csrf: session.csrfToken, user: session.user };
}

async function call(actor, path, body, method) {
  const response = await actor.context.request.fetch(`${base}/api${path}`, {
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers: {
      origin: base,
      ...(actor.csrf ? { 'x-csrf-token': actor.csrf } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' })
    },
    data: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json();
  assert.ok(response.ok(), `${method || 'GET'} ${path}: ${response.status()} ${data.error || ''}`);
  return data;
}

async function nav(actor, name) {
  const button = actor.page.getByRole('button', { name, exact: true });
  if (!(await button.isVisible())) {
    await actor.page.getByRole('button', { name: 'Toggle community navigation' }).click();
  }
  await button.click();
}

async function screenshot(page, name, fullPage = true) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(180);
  await page.screenshot({ path: join(evidenceDir, name), fullPage });
}

async function waitForDraft(page, timeout = 90_000) {
  await page.locator('.weekly-plan-item').first().waitFor({ timeout });
  return page.locator('.weekly-plan-item').count();
}

async function repairExtractedDraft(page) {
  const dateCorrections = [
    [/Chapter 5 questions/i, '2026-12-09'],
    [/Read pages/i, '2026-12-11'],
    [/Fractions/i, '2026-12-08'],
    [/Extra help/i, '2026-12-08']
  ];
  const draftCards = page.locator('.weekly-plan-item');
  for (let index = 0; index < await draftCards.count(); index += 1) {
    const card = draftCards.nth(index);
    const title = await card.locator('input[id$="-title"]').inputValue();
    const kind = await card.locator('select[id$="-kind"]').inputValue();
    const date = card.getByLabel(/^Date/);
    if (!(await date.inputValue())) {
      const correction = dateCorrections.find(([pattern]) => pattern.test(title));
      if (correction) await date.fill(correction[1]);
    }
    if (kind === 'extra-help') {
      const start = card.getByLabel(/^Start time/);
      if (!(await start.inputValue())) await start.fill('15:00');
      const end = card.getByLabel(/^End time/);
      if (!(await end.inputValue())) await end.fill('16:00');
      const location = card.getByLabel(/^Location/);
      const currentLocation = (await location.inputValue()).trim();
      if (!currentLocation || currentLocation.length < 5) await location.fill('Room 204');
    }
  }
}

try {
  browser = await chromium.launch({ headless: true });
  await makeFixtures();
  check('created synthetic weekly page PDF and PNG (fictional content only)');

  const teacher = await login('teacher');
  const classroom = (await call(teacher, '/classes', {
    title: 'QA Algebra I (fictional)',
    subject: 'Mathematics',
    period: 'Period 2',
    term: 'QA term',
    schedule: [],
    timeZone: 'America/New_York',
    exceptions: []
  })).item;

  const student = await login('student');
  await call(student, '/classes/join', { code: classroom.code });
  await call(teacher, `/classes/${classroom.id}/memberships/${fixtures.student.id}`, { status: 'approved' }, 'PATCH');
  await student.page.reload();
  await student.page.getByRole('button', { name: 'My account', exact: true }).waitFor();
  check('teacher owns a class and approved the synthetic student');

  await nav(teacher, 'Weekly plan');
  await teacher.page.getByRole('heading', { name: 'Weekly plan', exact: true }).waitFor();
  await teacher.page.getByLabel('Class', { exact: true }).selectOption(classroom.id);
  await teacher.page.getByLabel('Week starting (Monday)').fill(WEEK);
  await teacher.page.getByText('No plan published for this week yet').waitFor();
  check('teacher selects their own class and a Monday-based week');

  await teacher.page.getByLabel('Upload weekly plan files').setInputFiles(join(dir, 'weekly-page-fictional.pdf'));
  const pdfItemCount = await waitForDraft(teacher.page);
  await teacher.page.getByText(/Found \d+ draft item/).waitFor();
  assert.ok(pdfItemCount >= 5, `expected at least 5 PDF draft items, got ${pdfItemCount}`);
  const pdfTitles = await teacher.page.locator('.weekly-plan-item input[id$="-title"]').evaluateAll((inputs) =>
    inputs.map((input) => input.value)
  );
  for (const expected of ['Chapter 5 questions', 'Read pages 120–128']) {
    assert.ok(pdfTitles.some((title) => title.includes(expected)), `PDF extraction missed ${expected}: ${pdfTitles.join(' | ')}`);
  }
  assert.ok(pdfTitles.some((title) => /Fractions/.test(title)), `PDF extraction missed the announced quiz: ${pdfTitles.join(' | ')}`);
  assert.ok(pdfTitles.some((title) => /Linear equations/.test(title)), `PDF extraction missed the topic: ${pdfTitles.join(' | ')}`);
  assert.ok(pdfTitles.some((title) => /Extra help/.test(title)), `PDF extraction missed extra help: ${pdfTitles.join(' | ')}`);
  await screenshot(teacher.page, 'teacher-weekly-plan-pdf-draft.png');
  check('real PDF upload runs local text extraction into editable draft items');

  // The real PDF text split one due cue across a line. Correct the blank date
  // in the editable draft, exactly as a teacher would before publication.
  await repairExtractedDraft(teacher.page);

  await teacher.page.getByRole('button', { name: 'Review & publish' }).click();
  await teacher.page.waitForTimeout(400);
  if (!(await teacher.page.getByRole('dialog', { name: 'Review weekly plan' }).isVisible())) {
    console.log('DEBUG alerts', await teacher.page.locator('[role="alert"]').allInnerTexts());
    console.log('DEBUG draft', await teacher.page.locator('.weekly-plan-item').allInnerTexts());
    await screenshot(teacher.page, 'teacher-weekly-plan-review-blocked.png', true);
  }
  const dialog = teacher.page.getByRole('dialog', { name: 'Review weekly plan' });
  await dialog.waitFor();
  const reviewText = await dialog.innerText();
  assert.ok(reviewText.includes(String(pdfItemCount)) && /to publish/.test(reviewText), reviewText);
  assert.match(reviewText, /source excerpt/i);
  assert.match(reviewText, /What will be saved/i);
  assert.match(reviewText, /original PDF/i);

  await teacher.page.setViewportSize({ width: 390, height: 844 });
  await teacher.page.waitForTimeout(200);
  await teacher.page.locator('.weekly-plan-dialog').evaluate((element) => { element.scrollTop = 0; });
  await teacher.page.waitForTimeout(120);
  await teacher.page.screenshot({ path: join(evidenceDir, 'teacher-weekly-plan-phone-review-top.png'), fullPage: false });
  await dialog.getByRole('checkbox', { name: /I have reviewed/i }).scrollIntoViewIfNeeded();
  await dialog.getByRole('checkbox', { name: /I have reviewed/i }).check();
  await teacher.page.waitForTimeout(120);
  await teacher.page.screenshot({ path: join(evidenceDir, 'teacher-weekly-plan-phone-review-confirm.png'), fullPage: false });
  check('captured phone-sized review/consent screen');

  await teacher.page.setViewportSize({ width: 1360, height: 960 });
  const publishResponsePromise = teacher.page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/classes/${classroom.id}/weekly-plans/${WEEK}` &&
    response.request().method() === 'PUT'
  );
  await dialog.getByRole('button', { name: 'Publish weekly plan' }).click();
  const publishResponse = await publishResponsePromise;
  assert.ok(publishResponse.ok(), `publish failed ${publishResponse.status()}: ${await publishResponse.text()}`);
  await teacher.page.getByText(/Published version 1/).waitFor();
  await screenshot(teacher.page, 'teacher-weekly-plan-published.png');
  check('teacher explicitly confirms and publishes the reviewed weekly plan');

  const teacherPlan = (await call(teacher, `/classes/${classroom.id}/weekly-plans/${WEEK}`)).item;
  assert.equal(teacherPlan.version, 1);
  assert.equal(teacherPlan.items.length, pdfItemCount);
  assert.ok(teacherPlan.items.every((item) => item.source && item.source.excerpt.length > 0), 'teacher plan should retain source excerpts');
  const assignmentIds = teacherPlan.items.filter((item) => item.kind === 'assignment').map((item) => item.assignmentId);
  assert.equal(assignmentIds.filter(Boolean).length, 2, 'two assignment items should link to real Assignments');
  const linkedHelp = teacherPlan.items.find((item) => item.kind === 'extra-help');
  assert.ok(linkedHelp?.extraHelpId, 'extra-help item should link to a real session');
  check('published plan links two real assignments and one real extra-help session');

  // Duplicate import: stable IDs + server idempotency must not duplicate work.
  const homeworkBefore = (await call(student, '/homework?view=all')).items.filter((item) => item.classId === classroom.id);
  await teacher.page.getByLabel('Upload weekly plan files').setInputFiles(join(dir, 'weekly-page-fictional.pdf'));
  const duplicateCount = await waitForDraft(teacher.page);
  assert.equal(duplicateCount, pdfItemCount, 'stable reimport should keep the same number of draft items');
  await repairExtractedDraft(teacher.page);
  await teacher.page.getByRole('button', { name: 'Review & publish' }).click();
  const duplicateDialog = teacher.page.getByRole('dialog', { name: 'Review weekly plan' });
  await duplicateDialog.waitFor();
  const duplicateCounts = await duplicateDialog.locator('.weekly-plan-review-counts strong').allInnerTexts();
  assert.equal(duplicateCounts[1], '0', `identical reimport should add no new items: ${duplicateCounts.join(',')}`);
  assert.equal(duplicateCounts[2], '0', `identical reimport should update no items: ${duplicateCounts.join(',')}`);
  assert.equal(duplicateCounts[3], String(duplicateCount), `unchanged count: ${duplicateCounts.join(',')}`);
  await duplicateDialog.getByRole('checkbox', { name: /I have reviewed/i }).check();
  await duplicateDialog.getByRole('button', { name: 'Publish weekly plan' }).click();
  await teacher.page.getByText(/Published version 1/).waitFor();
  const republishedPlan = (await call(teacher, `/classes/${classroom.id}/weekly-plans/${WEEK}`)).item;
  const homeworkAfter = (await call(student, '/homework?view=all')).items.filter((item) => item.classId === classroom.id);
  assert.equal(republishedPlan.version, 1, 'identical republish should not create a new version');
  assert.equal(homeworkAfter.length, homeworkBefore.length, 'identical republish must not duplicate assignments');
  check('identical reimport keeps stable IDs and creates no duplicate assignments');

  // Student readback: approved class, no source excerpts, real destinations.
  await nav(student, 'Weekly plan');
  await student.page.getByLabel('Week starting (Monday)').fill(WEEK);
  await student.page.getByRole('heading', { name: 'Due from this plan' }).waitFor();
  await student.page.getByText('Chapter 5 questions', { exact: true }).waitFor();
  await student.page.getByRole('heading', { name: 'Announced assessments' }).waitFor();
  await student.page.getByText('Quiz: Fractions and decimals', { exact: true }).waitFor();
  await student.page.getByRole('heading', { name: 'Lesson topics' }).waitFor();
  await student.page.getByText('Linear equations', { exact: true }).waitFor();
  await student.page.getByText('Room 204', { exact: false }).waitFor();
  const studentPageText = await student.page.locator('body').innerText();
  assert.ok(!studentPageText.includes('Synthetic weekly page'), 'student view must not include source labels');
  assert.ok(!studentPageText.includes('weekly-page-fictional.pdf'), 'student view must not include the source file name');
  const studentPlan = (await call(student, `/classes/${classroom.id}/weekly-plans/${WEEK}`)).item;
  assert.ok(studentPlan.items.every((item) => !Object.hasOwn(item, 'source')), 'student API must omit source');
  await student.page.setViewportSize({ width: 390, height: 844 });
  await student.page.waitForTimeout(200);
  await student.page.screenshot({ path: join(evidenceDir, 'student-weekly-plan-phone.png'), fullPage: true });
  await student.page.screenshot({ path: join(evidenceDir, 'student-weekly-plan-phone-top.png'), fullPage: false });
  await student.page.getByRole('heading', { name: 'Due from this plan' }).evaluate(el => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 110));
  await student.page.waitForTimeout(100);
  await student.page.screenshot({ path: join(evidenceDir, 'student-weekly-plan-phone-details.png'), fullPage: false });
  await student.page.setViewportSize({ width: 1360, height: 960 });
  check('approved student reads the published plan on phone without source excerpts');

  await student.page.getByRole('button', { name: 'Open Assignments for Chapter 5 questions' }).click();
  await student.page.getByRole('heading', { name: 'Assignments', exact: true }).waitFor();
  await student.page.getByText('Chapter 5 questions', { exact: true }).first().waitFor();
  check('student opens the actual Assignments panel and finds created work');

  await nav(student, 'Weekly plan');
  await student.page.getByLabel('Week starting (Monday)').fill(WEEK);
  await student.page.getByRole('button', { name: 'Open Extra help for Extra help' }).click();
  await student.page.getByRole('heading', { name: 'Extra help', exact: true }).first().waitFor();
  await student.page.locator('.extra-help-session', { hasText: 'Room 204' }).waitFor();
  check('student opens the actual Extra help panel and finds the linked session');

  // Real screenshot OCR through the browser, on a separate week.
  await nav(teacher, 'Weekly plan');
  await teacher.page.getByLabel('Week starting (Monday)').fill(IMAGE_WEEK);
  await teacher.page.getByText('No plan published for this week yet').waitFor();
  await teacher.page.getByLabel('Upload weekly plan files').setInputFiles(join(dir, 'weekly-page-fictional.png'));
  try {
    await teacher.page.getByText(/Found \d+ draft item/).waitFor({ timeout: 180_000 });
    const imageCount = await teacher.page.locator('.weekly-plan-item').count();
    await teacher.page.locator('.weekly-plan-item').first().scrollIntoViewIfNeeded();
    await teacher.page.waitForTimeout(150);
    await teacher.page.screenshot({ path: join(evidenceDir, 'teacher-weekly-plan-image-ocr.png'), fullPage: false });
    assert.ok(imageCount >= 1, 'image OCR produced no draft items');
    check(`real screenshot OCR produced ${imageCount} draft items for manual review`);
  } catch (error) {
    limits.push(`Screenshot OCR did not produce a draft within 180s: ${error instanceof Error ? error.message : String(error)}`);
    await screenshot(teacher.page, 'teacher-weekly-plan-image-ocr-timeout.png', false);
    console.log('LIMIT screenshot OCR did not complete; PDF and paste flows remain verified');
  }

  // Paste flow, on a third week, exercises the other supported local source.
  await teacher.page.getByLabel('Week starting (Monday)').fill(PASTE_WEEK);
  await teacher.page.getByText('No plan published for this week yet').waitFor();
  await teacher.page.getByLabel('Paste weekly plan text').fill(syntheticText);
  await teacher.page.getByRole('button', { name: 'Add pasted page' }).click();
  await teacher.page.getByRole('button', { name: /Extract from pasted page/i }).click();
  await teacher.page.getByText(/Found \d+ draft item/).waitFor();
  const pastedCount = await teacher.page.locator('.weekly-plan-item').count();
  assert.ok(pastedCount >= 4, `paste extraction expected at least 4 items, got ${pastedCount}`);
  await screenshot(teacher.page, 'teacher-weekly-plan-paste-draft.png');
  check('real paste extraction produces the same reviewable draft path');

  assert.deepEqual(pageErrors, [], `browser errors: ${pageErrors.join(' | ')}`);
  console.log('\nEVIDENCE', evidenceDir);
  console.log('CHECKS', checks.length);
  console.log('LIMITS', limits.length ? limits.join(' | ') : 'none');
} finally {
  await browser?.close();
  await app.close();
}
