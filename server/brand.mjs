/**
 * White-label school branding for one ClassAmigo codebase.
 *
 * A deployment picks a preset with BRAND (see brand-presets.json) and may
 * override individual display strings through BRAND_* environment variables.
 * Branding is presentation only: it never grants access, changes campuses or
 * implies a school's endorsement. Every value is a bounded plain string; the
 * badge must be a same-origin asset under /brand/ so a config typo cannot make
 * browsers fetch third-party images.
 */
import {readFileSync} from 'node:fs';

const PRESET_FILE = new URL('./brand-presets.json', import.meta.url);
export const BRAND_PRESETS = Object.freeze(JSON.parse(readFileSync(PRESET_FILE, 'utf8')));
export const DEFAULT_BRAND_ID = BRAND_PRESETS.defaultBrand;
export const BRAND_THEMES = Object.freeze([...new Set(Object.values(BRAND_PRESETS.presets).map((p) => p.theme))]);

const BADGE_PATTERN = /^\/brand\/[a-z0-9][a-z0-9._-]{0,80}\.(svg|png|webp)$/;
const DOMAIN_PATTERN = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

function text(value, name, max = 160) {
  const out = String(value).trim();
  if (!out) throw new Error(`${name} must not be blank.`);
  if (out.length > max) throw new Error(`${name} must be at most ${max} characters.`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f<>]/.test(out)) throw new Error(`${name} contains characters that are not allowed.`);
  return out;
}

/** Resolve the effective brand from environment-style key/value pairs. */
export function resolveBrand(env = {}) {
  const id = (env.BRAND || DEFAULT_BRAND_ID).trim().toLowerCase();
  const preset = BRAND_PRESETS.presets[id];
  if (!preset) {
    throw new Error(`Unknown BRAND "${id}". Choose one of: ${Object.keys(BRAND_PRESETS.presets).join(', ')}.`);
  }
  const brand = structuredClone(preset);
  const set = (key, apply, max) => { if (env[key] !== undefined && env[key] !== '') apply(text(env[key], key, max)); };
  let schoolChanged = false;
  set('BRAND_SCHOOL_NAME', (v) => { brand.schoolName = v; schoolChanged = true; }, 80);
  set('BRAND_SCHOOL_FULL_NAME', (v) => { brand.schoolFullName = v; schoolChanged = true; }, 120);
  set('BRAND_COMMUNITY_LABEL', (v) => { brand.communityLabel = v; }, 60);
  set('BRAND_EYEBROW', (v) => { brand.eyebrow = v; }, 80);
  set('BRAND_SLOGAN_LEAD', (v) => { brand.slogan.lead = v; }, 60);
  set('BRAND_SLOGAN_ACCENT', (v) => { brand.slogan.accent = v; }, 60);
  set('BRAND_SUPPORTING', (v) => { brand.supporting = v; }, 160);
  set('BRAND_BADGE_ALT', (v) => { brand.badge.alt = v; }, 120);
  set('BRAND_SHORT_INDEPENDENCE', (v) => { brand.shortIndependence = v; }, 60);
  if (env.BRAND_BADGE_SRC) {
    const src = String(env.BRAND_BADGE_SRC).trim();
    if (!BADGE_PATTERN.test(src)) throw new Error('BRAND_BADGE_SRC must be a local /brand/<file>.svg|png|webp path.');
    brand.badge.src = src;
  }
  if (env.BRAND_THEME) {
    const theme = String(env.BRAND_THEME).trim();
    if (!BRAND_THEMES.includes(theme)) throw new Error(`BRAND_THEME must be one of: ${BRAND_THEMES.join(', ')}.`);
    brand.theme = theme;
  }
  if (env.BRAND_DOMAIN) {
    const domain = String(env.BRAND_DOMAIN).trim().toLowerCase();
    if (!DOMAIN_PATTERN.test(domain)) throw new Error('BRAND_DOMAIN must be a plain hostname.');
    brand.domain = domain;
  }
  if (env.BRAND_INDEPENDENCE_NOTICE) {
    brand.independenceNotice = text(env.BRAND_INDEPENDENCE_NOTICE, 'BRAND_INDEPENDENCE_NOTICE', 240);
  } else if (schoolChanged && brand.schoolName) {
    // Never keep a different school's disclaimer after a rename.
    brand.independenceNotice = `Independent student project. Not affiliated with, run by, or endorsed by ${brand.schoolFullName || brand.schoolName}.`;
  }
  return Object.freeze(brand);
}

/** Public, display-only fields returned by GET /api/config. */
export function publicBrand(brand) {
  return {
    id: brand.id,
    productName: brand.productName,
    domain: brand.domain,
    wordmark: [...brand.wordmark],
    schoolName: brand.schoolName,
    schoolFullName: brand.schoolFullName,
    communityLabel: brand.communityLabel,
    eyebrow: brand.eyebrow,
    slogan: {...brand.slogan},
    supporting: brand.supporting,
    badge: {...brand.badge},
    theme: brand.theme,
    independenceNotice: brand.independenceNotice,
    shortIndependence: brand.shortIndependence,
    campuses: {...brand.campuses}
  };
}
