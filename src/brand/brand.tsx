import {createContext, useContext, type ReactNode} from 'react';
import presetFile from '../../server/brand-presets.json';

/**
 * White-label display configuration. The server resolves it from BRAND/BRAND_*
 * environment variables and returns it on GET /api/config; until that answer
 * arrives (and in tests) the build's default preset is used. Branding is
 * presentation only — it never changes permissions, campuses or data.
 */
export interface Brand {
  id: string;
  productName: string;
  domain: string;
  wordmark: [string, string];
  schoolName: string | null;
  schoolFullName: string | null;
  communityLabel: string;
  eyebrow: string;
  slogan: {lead: string; accent: string};
  supporting: string;
  badge: {src: string; alt: string};
  theme: string;
  independenceNotice: string;
  shortIndependence: string;
  campuses: Record<string, string>;
}

type PresetFile = {defaultBrand: string; presets: Record<string, Brand>};
const file = presetFile as unknown as PresetFile;
export const BRAND_PRESETS = file.presets;
export const DEFAULT_BRAND: Brand = file.presets[file.defaultBrand];

const BADGE = /^\/brand\/[a-z0-9][a-z0-9._-]{0,80}\.(svg|png|webp)$/;
const s = (value: unknown, fallback: string, max = 240) =>
  typeof value === 'string' && value.trim() && value.length <= max ? value : fallback;
const ns = (value: unknown, fallback: string | null) =>
  value === null ? null : typeof value === 'string' && value.trim() && value.length <= 160 ? value : fallback;

/** Defensive merge of a server-supplied brand over the build default. */
export function normalizeBrand(raw: unknown, base: Brand = DEFAULT_BRAND): Brand {
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Partial<Record<keyof Brand, unknown>> & {slogan?: Record<string, unknown>; badge?: Record<string, unknown>; wordmark?: unknown};
  const preset = typeof r.id === 'string' && BRAND_PRESETS[r.id] ? BRAND_PRESETS[r.id] : base;
  const wordmark = Array.isArray(r.wordmark) && r.wordmark.length === 2 && r.wordmark.every((w) => typeof w === 'string' && w.length > 0 && w.length <= 40)
    ? [r.wordmark[0], r.wordmark[1]] as [string, string]
    : preset.wordmark;
  const badgeSrc = typeof r.badge?.src === 'string' && BADGE.test(r.badge.src) ? r.badge.src : preset.badge.src;
  const theme = typeof r.theme === 'string' && Object.values(BRAND_PRESETS).some((p) => p.theme === r.theme) ? r.theme : preset.theme;
  return {
    id: s(r.id, preset.id, 60),
    productName: s(r.productName, preset.productName, 60),
    domain: s(r.domain, preset.domain, 253),
    wordmark,
    schoolName: ns(r.schoolName, preset.schoolName),
    schoolFullName: ns(r.schoolFullName, preset.schoolFullName),
    communityLabel: s(r.communityLabel, preset.communityLabel, 60),
    eyebrow: s(r.eyebrow, preset.eyebrow, 80),
    slogan: {lead: s(r.slogan?.lead, preset.slogan.lead, 60), accent: s(r.slogan?.accent, preset.slogan.accent, 60)},
    supporting: s(r.supporting, preset.supporting, 160),
    badge: {src: badgeSrc, alt: s(r.badge?.alt, preset.badge.alt, 120)},
    theme,
    independenceNotice: s(r.independenceNotice, preset.independenceNotice),
    shortIndependence: s(r.shortIndependence, preset.shortIndependence, 60),
    campuses: r.campuses && typeof r.campuses === 'object' ? {...preset.campuses, ...(r.campuses as Record<string, string>)} : preset.campuses
  };
}

/** e.g. "ClassAmigo · River Dell School District" or just "ClassAmigo". */
export function brandTitle(brand: Brand) {
  return brand.schoolFullName ? `${brand.productName} · ${brand.schoolFullName}` : brand.productName;
}

/** "River Dell" or "your school" — for sentences that name the community. */
export function schoolLabel(brand: Brand, fallback = 'your school') {
  return brand.schoolName ?? fallback;
}

export function campusLabel(brand: Brand, campus: string) {
  return brand.campuses[campus] ?? campus;
}

/** Sync the document theme/title so the whole page (not one subtree) follows the brand. */
export function applyBrandToDocument(brand: Brand) {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.brandTheme = brand.theme;
  document.title = `${brandTitle(brand)} — study community`;
}

const BrandContext = createContext<Brand>(DEFAULT_BRAND);
export function BrandProvider({brand, children}: {brand: Brand; children: ReactNode}) {
  return <BrandContext.Provider value={brand}>{children}</BrandContext.Provider>;
}
export function useBrand() {
  return useContext(BrandContext);
}
