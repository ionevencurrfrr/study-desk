import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { chromium } from '@playwright/test';
import { createCommunityApp } from '../server/app.mjs';
import { createUser } from '../server/core.mjs';

/**
 * Real two-role browser check for Extra help.
 *
 * Uses disposable synthetic accounts and a real SQLite database. The teacher
 * publishes through the actual UI, the student follows and RSVPs, the teacher
 * sees the owner-only RSVP list, then the student withdraws and the teacher
 * refreshes to confirm the list changed. No push provider or email is used.
 *
 * Run after `npm run build`:
 *   PLAYWRIGHT_BROWSERS_PATH=/opt/data/home/.cache/ms-playwright \
 *     node scripts/extra-help-browser-check.mjs
 */

const scratch = resolve(process.env.TMPDIR || '.cache');
await mkdir(scratch, { recursive: true });
const dir = await mkdtemp(join(scratch, 'extra-help-browser-'));
const evidenceDir = resolve(process.env.EXTRA_HELP_EVIDENCE_DIR || '.cache/extra-help-evidence');
await mkdir(evidenceDir, { recursive: true });

const app = createCommunityApp({
  dbPath: join(dir, 'extra-help.sqlite'),
  staticDir: resolve('dist')
});
const password = randomBytes(24).toString('base64url');
const fixtures = {};
for (const [key, role, verified] of [
  ['teacher', 'teacher', true],
  ['student', 'student', false]
]) {
  fixtures[key] = createUser(app.store, {
    username: `qa.extra.${key}`,
    displayName: key === 'teacher' ? 'QA Teacher' : 'QA Student',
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
let browser;

const check = (name) => {
  checks.push(name);
  console.log('PASS', name);
};

function nyDate(daysAhead) {
  const target = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(target).filter((part) => part.type !== 'literal').map((part) => [part.type, part.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

async function login(key, viewport = { width: 1360, height: 960 }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(`${key}: ${error.message}`));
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
      'x-csrf-token': actor.csrf,
      ...(body === undefined ? {} : { 'content-type': 'application/json' })
    },
    data: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json();
  assert.ok(response.ok(), `${method || 'request'} ${path}: ${response.status()} ${data.error || ''}`);
  return data;
}

async function nav(actor, name) {
  const button = actor.page.getByRole('button', { name, exact: true });
  if (!(await button.isVisible())) {
    await actor.page.getByRole('button', { name: 'Toggle community navigation' }).click();
  }
  await button.click();
}

async function waitForAction(page, predicate, action) {
  const responsePromise = page.waitForResponse((response) => predicate(new URL(response.url()).pathname, response));
  const [response] = await Promise.all([responsePromise, action()]);
  assert.ok(response.ok(), `${response.url()}: ${response.status()} ${await response.text()}`);
  return response.json();
}

async function capture(page, name) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(evidenceDir, name), fullPage: true });
}

try {
  browser = await chromium.launch({ headless: true });
  const teacher = await login('teacher');
  const student = await login('student');

  // Fail clearly if the extra-help routes are not registered yet.
  const probe = await teacher.context.request.get(`${base}/api/extra-help`);
  assert.equal(probe.status(), 200, 'Extra-help routes are not ready on this build.');
  check('the composed community app exposes extra-help routes');

  const classroom = (await call(teacher, '/classes', {
    title: 'QA Algebra I',
    subject: 'Mathematics',
    period: 'Period 2',
    term: 'QA term',
    schedule: [],
    timeZone: 'America/New_York',
    exceptions: []
  })).item;
  await call(student, '/classes/join', { code: classroom.code });
  await call(teacher, `/classes/${classroom.id}/memberships/${fixtures.student.id}`, { status: 'approved' }, 'PATCH');
  await student.page.reload();
  await student.page.getByRole('button', { name: 'My account', exact: true }).waitFor();
  await student.page.getByRole('heading', { name: 'Your day, together.' }).waitFor();
  await capture(student.page, 'student-home-extra-help-entry.png');
  check('teacher owns a class and approved the synthetic student into it');

  await nav(teacher, 'Extra help');
  await teacher.page.getByRole('heading', { name: 'Extra help', exact: true }).waitFor();
  await teacher.page.getByLabel('Class you own').selectOption(classroom.id);
  await teacher.page.getByLabel('Session title', { exact: true }).fill('QA Algebra review');
  const date = nyDate(7);
  await teacher.page.getByLabel('Date', { exact: true }).fill(date);
  await teacher.page.getByLabel('Start time (Eastern)', { exact: true }).fill('15:30');
  await teacher.page.getByLabel('End time (Eastern)', { exact: true }).fill('16:15');
  await teacher.page.getByLabel('Location (optional)', { exact: true }).fill('Room 204');
  await teacher.page.getByLabel('Note for students (optional)', { exact: true }).fill('Bring one practice problem.');
  await teacher.page.getByRole('button', { name: 'Review & publish' }).click();
  const publishDialog = teacher.page.getByRole('dialog', { name: 'Publish this extra-help session?' });
  await publishDialog.waitFor();
  assert.match(await publishDialog.textContent(), /America\/New_York \(Eastern\)/);
  const published = await waitForAction(
    teacher.page,
    (path, response) => path === `/api/classes/${classroom.id}/extra-help` && response.request().method() === 'POST',
    () => publishDialog.getByRole('button', { name: 'Publish session' }).click()
  );
  const session = published.item;
  await teacher.page.getByText(/Session published for QA Algebra I/).waitFor();
  check('teacher confirms and publishes a real session in America/New_York');

  await nav(student, 'Extra help');
  await student.page.getByRole('heading', { name: 'Extra help', exact: true }).waitFor();
  await student.page.getByRole('heading', { name: 'QA Algebra review' }).waitFor();
  const follow = student.page.getByLabel('Follow updates for QA Algebra I');
  assert.equal(await follow.isChecked(), false, 'Follow should start unchecked in a fresh class.');
  await waitForAction(
    student.page,
    (path, response) => path === `/api/classes/${classroom.id}/extra-help-follow` && response.request().method() === 'POST',
    () => follow.click()
  );
  await student.page.waitForFunction(() => document.querySelector('input[aria-label="Follow updates for QA Algebra I"]')?.checked === true);
  assert.equal(await follow.isChecked(), true, 'The follow checkbox should reflect the persisted choice.');
  check('student follows class updates separately from RSVP');

  await student.page.setViewportSize({ width: 390, height: 844 });
  await student.page.reload();
  await nav(student, 'Extra help');
  await student.page.getByRole('button', { name: 'RSVP to attend QA Algebra review' }).waitFor();
  await student.page.screenshot({path:join(evidenceDir,'student-extra-help-phone-overview.png'),fullPage:false});
  await student.page.locator('.extra-help-session').first().evaluate(el=>window.scrollTo(0,el.getBoundingClientRect().top+window.scrollY-90));
  await student.page.waitForTimeout(100);
  await student.page.screenshot({path:join(evidenceDir,'student-extra-help-phone-session.png'),fullPage:false});
  await student.page.setViewportSize({ width: 1360, height: 960 });
  const rsvp = await waitForAction(
    student.page,
    (path, response) => path === `/api/extra-help/${session.id}/rsvp` && response.request().method() === 'POST',
    () => student.page.getByRole('button', { name: 'RSVP to attend QA Algebra review' }).click()
  );
  assert.equal(rsvp.attending, true);
  assert.equal(rsvp.item.myRsvp, true);
  await student.page.getByText(/RSVP saved for QA Algebra review/).waitFor();
  await capture(student.page, 'student-extra-help-desktop.png');
  await student.page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await student.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await capture(student.page, 'student-extra-help-mobile.png');
  check('student RSVP is persisted and the student page fits desktop and 390px mobile');

  await teacher.page.getByRole('button', { name: 'Refresh extra help' }).click();
  await teacher.page.getByText('QA Algebra review').first().waitFor();
  await teacher.page.getByRole('button', { name: 'View RSVP list for QA Algebra review' }).click();
  await teacher.page.getByRole('region', { name: 'RSVP list for QA Algebra review' }).waitFor();
  await teacher.page.getByText('QA Student', { exact: true }).waitFor();
  await teacher.page.getByText(/Planning to attend — RSVP is not attendance/).waitFor();
  await capture(teacher.page, 'teacher-extra-help-desktop.png');
  await teacher.page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await teacher.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await capture(teacher.page, 'teacher-extra-help-mobile.png');
  check('owner teacher sees only RSVP planning names and labels them as not attendance');

  const withdraw = await waitForAction(
    student.page,
    (path, response) => path === `/api/extra-help/${session.id}/rsvp` && response.request().method() === 'POST',
    () => student.page.getByRole('button', { name: 'Cancel RSVP for QA Algebra review' }).click()
  );
  assert.equal(withdraw.attending, false);
  await student.page.getByText(/RSVP removed from QA Algebra review/).waitFor();
  check('student can withdraw the RSVP');

  await teacher.page.setViewportSize({ width: 1360, height: 960 });
  await teacher.page.getByRole('button', { name: 'Refresh extra help' }).click();
  await teacher.page.getByText('QA Algebra review').first().waitFor();
  await teacher.page.getByRole('button', { name: 'View RSVP list for QA Algebra review' }).click();
  const attendeeRegion = teacher.page.getByRole('region', { name: 'RSVP list for QA Algebra review' });
  await attendeeRegion.waitFor();
  await attendeeRegion.getByText(/No students have RSVP’d yet/).waitFor();
  assert.equal(await attendeeRegion.getByText('QA Student', { exact: true }).count(), 0);
  await capture(teacher.page, 'teacher-extra-help-after-withdraw.png');
  check('teacher refresh reflects the withdrawal without an attendance claim');

  assert.deepEqual(pageErrors, []);
  const evidence = {
    checks,
    pageErrors,
    publishedSessionId: session.id,
    classId: classroom.id,
    date,
    evidenceDir
  };
  await writeFile(join(evidenceDir, 'results.json'), JSON.stringify(evidence, null, 2));
  console.log('EVIDENCE', evidenceDir);
} finally {
  await browser?.close();
  await app.close();
  await rm(dir, { recursive: true, force: true });
}
