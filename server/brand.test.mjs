import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { resolveBrand, publicBrand, BRAND_PRESETS, DEFAULT_BRAND_ID } from './brand.mjs';
import { configFromEnv } from './config.mjs';
import { createCommunityApp } from './app.mjs';

test('every preset keeps the ClassAmigo product name and an independence notice', () => {
  for (const id of Object.keys(BRAND_PRESETS.presets)) {
    const brand = resolveBrand({ BRAND: id });
    assert.equal(brand.productName, 'ClassAmigo');
    assert.deepEqual(brand.wordmark, ['Class', 'Amigo']);
    assert.match(brand.independenceNotice, /Independent student project/);
    assert.match(brand.badge.src, /^\/brand\//);
  }
});

test('default brand is the configured preset id and unknown presets are refused', () => {
  assert.equal(resolveBrand({}).id, DEFAULT_BRAND_ID);
  assert.throws(() => resolveBrand({ BRAND: 'not-a-school' }), /Unknown BRAND/);
});

test('neutral ClassAmigo preset names no school', () => {
  const brand = resolveBrand({ BRAND: 'classamigo' });
  assert.equal(brand.schoolName, null);
  assert.equal(brand.theme, 'classamigo');
  assert.doesNotMatch(JSON.stringify(brand), /River Dell/);
});

test('River Dell preset carries its badge, slogan and not-affiliated wording', () => {
  const brand = resolveBrand({ BRAND: 'river-dell' });
  assert.equal(brand.schoolName, 'River Dell');
  assert.equal(brand.slogan.lead, 'River Dell.');
  assert.equal(brand.badge.src, '/brand/river-dell-badge.svg');
  assert.match(brand.independenceNotice, /Not affiliated with, run by, or endorsed by River Dell School District/);
});

test('env overrides are bounded, local-only and rewrite the disclaimer for a new school', () => {
  const brand = resolveBrand({ BRAND: 'river-dell', BRAND_SCHOOL_NAME: 'Maple Ridge', BRAND_SCHOOL_FULL_NAME: 'Maple Ridge Schools', BRAND_SLOGAN_LEAD: 'Maple Ridge.', BRAND_BADGE_SRC: '/brand/maple.png', BRAND_THEME: 'classamigo' });
  assert.equal(brand.schoolName, 'Maple Ridge');
  assert.equal(brand.badge.src, '/brand/maple.png');
  assert.equal(brand.theme, 'classamigo');
  assert.match(brand.independenceNotice, /endorsed by Maple Ridge Schools\./);
  assert.doesNotMatch(brand.independenceNotice, /River Dell/);
  assert.throws(() => resolveBrand({ BRAND_BADGE_SRC: 'https://evil.example/x.png' }), /local \/brand/);
  assert.throws(() => resolveBrand({ BRAND_BADGE_SRC: '/brand/../server/x.svg' }), /local \/brand/);
  assert.throws(() => resolveBrand({ BRAND_THEME: 'neon' }), /BRAND_THEME/);
  assert.throws(() => resolveBrand({ BRAND_SLOGAN_LEAD: '<script>' }), /not allowed/);
  assert.throws(() => resolveBrand({ BRAND_SUPPORTING: 'x'.repeat(161) }), /at most/);
  assert.throws(() => resolveBrand({ BRAND_DOMAIN: 'https://x.com' }), /plain hostname/);
});

test('configFromEnv resolves the brand and /api/config exposes only display fields', async () => {
  const config = configFromEnv({ BRAND: 'river-dell' });
  assert.equal(config.brand.id, 'river-dell');
  const app = createCommunityApp({ dbPath: ':memory:', brand: resolveBrand({ BRAND: 'river-dell' }), push: { publicKey: '', privateKey: '', subject: '' } });
  try {
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const res = await fetch(`http://127.0.0.1:${app.server.address().port}/api/config`, { headers: { host: 'localhost' } });
    const json = await res.json();
    assert.equal(json.name, 'ClassAmigo');
    assert.equal(json.community, 'River Dell');
    assert.equal(json.brand, 'ClassAmigo · River Dell School District');
    assert.deepEqual(json.branding, publicBrand(resolveBrand({ BRAND: 'river-dell' })));
  } finally {
    await app.close();
  }
});

test('rdhs branch: River Dell is the default brand for rdhs.classamigo.com', () => {
  const brand = resolveBrand({});
  assert.equal(DEFAULT_BRAND_ID, 'river-dell');
  assert.equal(brand.domain, 'rdhs.classamigo.com');
  assert.equal(brand.theme, 'river-dell');
  assert.match(brand.independenceNotice, /River Dell School District/);
});
