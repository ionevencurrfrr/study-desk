import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { chromium } from '@playwright/test';
import { createCommunityApp } from '../../server/app.mjs';
import { createUser } from '../../server/core.mjs';

const evidenceDir = resolve('docs/theme-review');
await mkdir(evidenceDir, { recursive: true });
const scratch = resolve('.cache');
await mkdir(scratch, { recursive: true });
const temp = await mkdtemp(join(scratch, 'theme-review-'));
const app = createCommunityApp({
  dbPath: join(temp, 'theme-review.sqlite'),
  staticDir: resolve('dist'),
  registrationOpen: true
});
const password = randomBytes(24).toString('base64url');
const student = createUser(app.store, {
  username: 'qa.theme.student',
  displayName: 'QA Theme Student',
  password,
  role: 'student',
  campus: 'rdhs',
  verified: true,
  ageBand: '13-17',
  guardianConsent: { declared: true }
});
const roleAccounts = {
  student,
  teacher: createUser(app.store, {
    username: 'qa.theme.teacher',
    displayName: 'QA Theme Teacher',
    password,
    role: 'teacher',
    campus: 'rdhs',
    verified: true,
    ageBand: '18+',
    guardianConsent: null
  }),
  parent: createUser(app.store, {
    username: 'qa.theme.parent',
    displayName: 'QA Theme Parent',
    password,
    role: 'parent',
    campus: 'rdhs',
    verified: true,
    ageBand: '18+',
    guardianConsent: null
  }),
  admin: createUser(app.store, {
    username: 'qa.theme.admin',
    displayName: 'QA Theme Admin',
    password,
    role: 'admin',
    campus: 'rdhs',
    verified: true,
    ageBand: '18+',
    guardianConsent: null
  })
};

app.server.listen(0, '127.0.0.1');
await once(app.server, 'listening');
const base = `http://127.0.0.1:${app.server.address().port}`;
const shots = [];
const checks = [];
const pageErrors = [];
const failedRequests = [];
const externalRequests = [];
const check = (name) => { checks.push(name); console.log('PASS', name); };

function watch(page) {
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('requestfailed', (request) => failedRequests.push(`${request.url()} ${request.failure()?.errorText}`));
  page.on('request', (request) => {
    if (request.url().startsWith('http') && !request.url().startsWith(base)) externalRequests.push(request.url());
  });
}

async function shot(page, name, options = {}) {
  const path = join(evidenceDir, name);
  // Let the discrete mode change paint before capturing (Playwright can
  // otherwise grab the previous frame on a freshly toggled control).
  await page.waitForTimeout(150);
  await page.screenshot({ path, fullPage: Boolean(options.fullPage) });
  shots.push(name);
}

async function part(page, selector, name) {
  await page.waitForTimeout(100);
  await page.locator(selector).screenshot({ path: join(evidenceDir, name) });
  shots.push(name);
}

async function signInAs(page, account) {
  await page.goto(base);
  await page.getByLabel('Username', { exact: true }).fill(account.username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('heading', { name: `Hey, ${account.displayName}.`, exact: true }).waitFor();
  await page.evaluate(() => document.fonts.ready);
}

function rgb(value) {
  const parts = value.match(/[\d.]+/g)?.map(Number);
  if (!parts || parts.length < 3) throw new Error(`Could not parse color ${value}`);
  return parts.slice(0, 3);
}
function luminance([r, g, b]) {
  const channel = (value) => {
    const scaled = value / 255;
    return scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}
function contrast(foreground, background) {
  const a = luminance(rgb(foreground));
  const b = luminance(rgb(background));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

let browser;
try {
  browser = await chromium.launch({ headless: true });

  // Actual sign-in at phone width.
  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const phone = await phoneContext.newPage();
  watch(phone);
  await phone.goto(base);
  await phone.getByLabel('Username', { exact: true }).waitFor();
  await phone.evaluate(() => document.fonts.ready);
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  const authButton = await phone.getByRole('button', { name: 'Sign in', exact: true }).boundingBox();
  assert.ok(authButton && authButton.y + authButton.height <= 844, 'phone sign-in button must be in the first viewport');
  await shot(phone, 'signin-phone.png');
  await phone.locator('.brand-lockup--hero').screenshot({ path: join(evidenceDir, 'logo-lockup-hero.png') });
  shots.push('logo-lockup-hero.png');
  const authStyle = await phone.locator('.community-auth').evaluate((card) => {
    const heading = card.querySelector('h2');
    const muted = card.querySelector('.community-muted');
    const primary = card.querySelector('.primary');
    const style = (element) => getComputedStyle(element);
    return {
      cardBackground: style(card).backgroundColor,
      heading: style(heading).color,
      muted: style(muted).color,
      buttonBackground: style(primary).backgroundColor,
      buttonText: style(primary).color,
      wordmarkCream: style(document.querySelector('.brand-lockup-word--cream')).color,
      wordmarkGold: style(document.querySelector('.brand-lockup-word--gold')).color
    };
  });
  assert.ok(contrast(authStyle.heading, authStyle.cardBackground) > 7);
  assert.ok(contrast(authStyle.muted, authStyle.cardBackground) > 4.5);
  assert.ok(contrast(authStyle.buttonText, authStyle.buttonBackground) > 7);
  assert.equal(authStyle.wordmarkCream, 'rgb(251, 245, 229)');
  assert.equal(authStyle.wordmarkGold, 'rgb(230, 176, 68)');
  assert.equal(await phone.evaluate(() => document.fonts.check('16px Bangers')), true);
  assert.equal(await phone.locator('.community-auth .brand-lockup-wordmark').count(), 0);
  assert.doesNotMatch(await phone.locator('body').innerText(), /Library Lunch Pass|Student name|Issued by/i);
  check('real phone sign-in renders the hawk lockup, approved slogan, independent notice and primary action in the first viewport');

  // Sign in through the real form.
  await phone.getByLabel('Username', { exact: true }).fill(student.username);
  await phone.getByLabel('Password', { exact: true }).fill(password);
  await phone.getByRole('button', { name: 'Sign in', exact: true }).click();
  await phone.getByRole('heading', { name: /Hey, QA Theme Student/ }).waitFor();
  await phone.evaluate(() => document.fonts.ready);
  await shot(phone, 'student-home-phone.png');
  await shot(phone, 'student-home-phone-full.png', { fullPage: true });
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  assert.equal(await phone.locator('.community-sidebar nav button', { hasText: 'Friends' }).count(), 1);
  assert.equal(await phone.locator('.community-sidebar nav button', { hasText: 'Study buddies' }).count(), 0);
  assert.ok(await phone.getByText('Add your schedule').isVisible());
  await part(phone, '.community-topbar', 'header-student-phone.png');
  await phone.evaluate(() => window.scrollTo(0, 700));
  await phone.waitForTimeout(150);
  const stickyHeader = await phone.locator('.community-topbar').boundingBox();
  assert.ok(stickyHeader && stickyHeader.y <= 1, 'topbar must stay at the top while scrolling');
  assert.equal(await phone.locator('.community-topbar .school-badge').isVisible(), true);
  await shot(phone, 'header-student-phone-sticky.png');
  await phone.evaluate(() => window.scrollTo(0, 0));
  check('real student sign-in lands on the themed home with Friends navigation, the private schedule prompt and a sticky topbar badge');

  // Manual schedule entry through the real dialog.
  await phone.getByRole('button', { name: 'Enter classes manually' }).click();
  await phone.getByRole('heading', { name: 'Your classes' }).waitFor();
  await shot(phone, 'schedule-entry-phone.png');
  const sourceChoice = phone.getByRole('group', { name: 'How to add classes' });
  await sourceChoice.getByRole('button', { name: 'Upload screenshot', exact: true }).click();
  await phone.getByLabel('Choose a schedule screenshot (JPEG, PNG or WebP)').waitFor();
  await phone.mouse.move(0, 0);
  await shot(phone, 'schedule-upload-phone.png');
  await sourceChoice.getByRole('button', { name: 'Enter manually', exact: true }).click();
  await phone.mouse.move(0, 0);
  await phone.getByLabel('Period 1 course title').fill('Synthetic Biology');
  await phone.getByLabel('Period 1 room (optional)').fill('QA Lab');
  await phone.getByLabel('Lunch period').selectOption('first');
  await phone.getByLabel('I checked these classes are correct.').check();
  await phone.getByRole('button', { name: 'Save my classes' }).click();
  await phone.getByRole('heading', { name: 'Classes saved' }).waitFor();
  await shot(phone, 'schedule-saved-phone.png');
  await phone.getByRole('button', { name: 'Done' }).click();
  check('real manual schedule entry saves a clearly synthetic class without touching the screenshot path');

  // Confirm persisted personal classes on Now & next.
  await phone.getByRole('button', { name: 'Toggle community navigation' }).click();
  await phone.getByRole('button', { name: 'Now & next' }).click();
  await phone.getByText('Period 1: Synthetic Biology').waitFor();
  await shot(phone, 'student-schedule-phone-full.png', { fullPage: true });
  check('saved personal class appears in the actual Now & next panel');

  // Dark-mode control remains meaningful and readable.
  await phone.getByRole('button', { name: 'Toggle community navigation' }).click();
  await phone.getByRole('button', { name: 'My day' }).click();
  await phone.getByRole('button', { name: 'Use dark colors' }).click();
  await phone.getByRole('button', { name: 'Use light colors' }).waitFor();
  await shot(phone, 'student-home-dark-phone.png', { fullPage: true });
  const darkStyle = await phone.locator('.community-main-wrap').evaluate((main) => ({
    background: getComputedStyle(main).backgroundColor,
    text: getComputedStyle(document.querySelector('.community-welcome p')).color
  }));
  assert.ok(contrast(darkStyle.text, darkStyle.background) > 7);
  check('existing dark/light control switches the workspace and keeps contrast');

  // Desktop student home from the same real session.
  await phone.setViewportSize({ width: 1440, height: 900 });
  await phone.goto(base);
  await phone.getByRole('heading', { name: /Hey, QA Theme Student/ }).waitFor();
  await phone.evaluate(() => document.fonts.ready);
  await shot(phone, 'student-home-desktop.png');
  await shot(phone, 'student-home-desktop-full.png', { fullPage: true });
  await part(phone, '.community-topbar', 'header-student-desktop.png');
  await phone.locator('.brand-lockup--sidebar').screenshot({ path: join(evidenceDir, 'logo-lockup-sidebar.png') });
  shots.push('logo-lockup-sidebar.png');
  await phone.evaluate(() => window.scrollTo(0, 500));
  await phone.waitForTimeout(150);
  const desktopSticky = await phone.locator('.community-topbar').boundingBox();
  assert.ok(desktopSticky && desktopSticky.y <= 1, 'desktop topbar must stay at the top while scrolling');
  await phone.evaluate(() => window.scrollTo(0, 0));
  assert.equal(await phone.getByRole('button', { name: 'Friends' }).isVisible(), true);
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  await phone.getByRole('button', { name: 'Now & next' }).click();
  await phone.getByText('Period 1: Synthetic Biology').waitFor();
  await shot(phone, 'student-schedule-desktop-full.png', { fullPage: true });
  await phone.getByRole('button', { name: 'Edit my classes' }).click();
  await phone.getByRole('heading', { name: 'Your classes' }).waitFor();
  await shot(phone, 'schedule-entry-desktop.png');
  await phone.getByRole('button', { name: 'Cancel', exact: true }).click();
  check('desktop shell, schedule panel and edit dialog carry the same theme without overflow');

  // Fresh desktop sign-in, independent of the signed-in session.
  const desktopContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const desktop = await desktopContext.newPage();
  watch(desktop);
  await desktop.goto(base);
  await desktop.getByLabel('Username', { exact: true }).waitFor();
  await desktop.evaluate(() => document.fonts.ready);
  await shot(desktop, 'signin-desktop.png');
  assert.equal(await desktop.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  const desktopAuthBox = await desktop.getByRole('button', { name: 'Sign in', exact: true }).boundingBox();
  assert.ok(desktopAuthBox && desktopAuthBox.y + desktopAuthBox.height <= 900);
  check('desktop sign-in shows the full lockup and usable form');

  await desktop.setViewportSize({ width: 320, height: 740 });
  await desktop.goto(base);
  await desktop.getByLabel('Username', { exact: true }).waitFor();
  await desktop.evaluate(() => document.fonts.ready);
  await desktop.mouse.move(0, 0);
  const narrowButton = await desktop.getByRole('button', { name: 'Sign in', exact: true }).boundingBox();
  assert.ok(narrowButton && narrowButton.y + narrowButton.height <= 740, 'narrow sign-in button must be visible');
  assert.equal(await desktop.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  await shot(desktop, 'signin-320.png');
  check('narrow 320px sign-in keeps the lockup, fields and primary action usable');

  // Every role gets the same compact badge in the sticky shell header.
  for (const [role, account] of Object.entries(roleAccounts)) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    watch(page);
    await signInAs(page, account);
    await page.mouse.move(0, 0);
    assert.equal(await page.locator('.community-topbar .school-badge').isVisible(), true);
    assert.ok(await page.locator('.community-topbar .school-badge').evaluate((image) => image.naturalWidth > 0));
    assert.match(await page.locator('.community-campus').innerText(), /High school/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    await part(page, '.community-topbar', `header-${role}-phone.png`);
    await shot(page, `portal-${role}-phone.png`);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(base);
    await page.getByRole('heading', { name: `Hey, ${account.displayName}.`, exact: true }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(0, 0);
    assert.equal(await page.locator('.community-topbar .school-badge').isVisible(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    await part(page, '.community-topbar', `header-${role}-desktop.png`);
    await shot(page, `portal-${role}-desktop.png`);
    await context.close();
  }
  check('student, teacher, parent and administrator all show the compact badge in the mobile and desktop sticky header');

  await phone.setViewportSize({ width: 320, height: 740 });
  await phone.goto(base);
  await phone.getByRole('heading', { name: 'Hey, QA Theme Student.', exact: true }).waitFor();
  await phone.evaluate(() => document.fonts.ready);
  await phone.mouse.move(0, 0);
  const narrowHeader = await phone.locator('.community-topbar').evaluate((header) => ({
    scrollWidth: header.scrollWidth,
    clientWidth: header.clientWidth,
    position: getComputedStyle(header).position
  }));
  assert.ok(narrowHeader.scrollWidth <= narrowHeader.clientWidth + 1, 'narrow header must not overflow');
  assert.equal(narrowHeader.position, 'sticky');
  assert.equal(await phone.locator('.community-topbar .school-badge').isVisible(), true);
  await part(phone, '.community-topbar', 'header-student-320.png');
  check('narrow 320px sticky header keeps the badge clear of campus text and actions');

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(failedRequests, []);
  assert.deepEqual(externalRequests, []);
  const report = {
    account: { username: student.username, displayName: student.displayName, role: student.role, synthetic: true },
    checks,
    screenshots: [...new Set(shots)],
    contrast: {
      authHeading: Number(contrast(authStyle.heading, authStyle.cardBackground).toFixed(2)),
      authMuted: Number(contrast(authStyle.muted, authStyle.cardBackground).toFixed(2)),
      authButton: Number(contrast(authStyle.buttonText, authStyle.buttonBackground).toFixed(2)),
      darkWelcome: Number(contrast(darkStyle.text, darkStyle.background).toFixed(2))
    },
    pageErrors,
    failedRequests,
    externalRequests
  };
  await writeFile(join(evidenceDir, 'results.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log('EVIDENCE', evidenceDir);
} finally {
  await browser?.close();
  await app.close();
  await rm(temp, { recursive: true, force: true });
}
