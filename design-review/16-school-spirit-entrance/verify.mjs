import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const base = new URL('./', import.meta.url);
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  const errors = [];
  const failed = [];
  const external = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('requestfailed', (request) => failed.push(`${request.url()} ${request.failure()?.errorText}`));
  page.on('request', (request) => {
    if (!request.url().startsWith('file:')) external.push(request.url());
  });

  for (const [name, width, height] of [['phone', 390, 844], ['desktop', 1440, 960], ['narrow', 320, 740]]) {
    await page.setViewportSize({ width, height });
    await page.goto(new URL('index.html', base).href);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(100);

    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${name}: horizontal overflow`);
    assert.equal((await page.locator('.slogan').innerText()).replace(/\s+/g, ' ').trim(), 'River Dell. Learning together.');
    assert.equal((await page.locator('.promise').innerText()).replace(/\s+/g, ' ').trim(), 'Think clearly. Communicate respectfully. Learn with confidence.');
    assert.match(await page.locator('footer').innerText(), /Independent student project\. Not a district-operated service\./);
    assert.match(await page.locator('.review').innerText(), /Preview only/i);

    const badge = page.locator('.badge');
    assert.equal(await badge.getAttribute('src'), '../../public/brand/river-dell-badge.svg');
    assert.equal(await badge.getAttribute('alt'), 'River Dell High School Hawks Fly Higher badge');
    assert.ok(await badge.evaluate((image) => image.naturalWidth > 0), `${name}: badge image loaded`);
    assert.ok(await page.evaluate(() => document.fonts.check('16px Bangers')), `${name}: Bangers loaded`);

    for (const role of ['Student', 'Teacher', 'Parent', 'School']) {
      const button = page.locator(`[data-role="${role}"]`);
      assert.equal(await button.isVisible(), true, `${name}: ${role} visible`);
      const box = await button.boundingBox();
      assert.ok(box && box.y + box.height <= height, `${name}: ${role} within first viewport`);
    }

    if (name !== 'narrow') {
      await page.screenshot({ path: fileURLToPath(new URL(`./${name}.png`, base)), fullPage: false });
    }

    await page.locator('[data-role="Teacher"]').click();
    assert.equal(await page.locator('[data-role="Teacher"]').getAttribute('aria-pressed'), 'true');
    const status = (await page.locator('#selection').innerText()).replace(/\s+/g, ' ').trim();
    assert.match(status, /does not sign you in/);
    assert.match(status, /grant class, staff or family access/);
    assert.doesNotMatch(status, /granted|signed in|success/i);

    if (name === 'phone') {
      await page.screenshot({ path: fileURLToPath(new URL('./phone-selected.png', base)), fullPage: true });
    }
    console.log(`${name}: lockup, four roles, preview boundary and overflow pass`);
  }

  assert.deepEqual(errors, []);
  assert.deepEqual(failed, []);
  assert.deepEqual(external, []);
  console.log('All local assets loaded; no external requests, failed requests or page errors.');
} finally {
  await browser.close();
}
