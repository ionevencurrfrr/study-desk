/**
 * Deterministic text helpers shared by the study engine.
 * No network, no model calls: everything here is local string processing.
 */

const STOPWORDS = new Set(
  (
    'a an the and or but if then than so because as of at by for from in into on onto over under to with within without ' +
    'is are was were be been being am do does did doing have has had having will would can could should may might must ' +
    'this that these those there here it its they them their he him his she her hers we us our you your i me my mine ' +
    'who whom whose which what when where why how not no nor only also just very too more most much many some any each ' +
    'other another such own same about above after again against all both down during few further once out off up ' +
    'while through between before below since until per via etc eg ie'
  ).split(/\s+/),
);

const PRONOUN_START = /^(he|she|it|they|this|that|these|those|there|we|you|i|his|her|their|its)\b/i;
const HEADING_START =
  /^(chapter|part|section|act|scene|appendix|unit|lesson|contents|index|bibliography|references|glossary|figure|table)\b/i;

const ABBREVIATIONS = /\b(Mr|Mrs|Ms|Dr|Prof|St|Jr|Sr|vs|etc)\./g;

export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function isHeadingLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 90) return false;
  return HEADING_START.test(trimmed) || /^[A-Z0-9][A-Z0-9 ,.'’&-]{2,60}$/.test(trimmed);
}

/**
 * Split page text into sentence-like units. Line breaks are boundaries too, so
 * extracted material without punctuation (slide bullets, OCR lines) still works.
 */
export function splitSentences(text: string): string[] {
  if (!text) return [];
  const joined = text
    .replace(/\r\n?/g, '\n')
    .replace(/(\p{Ll})-\n(\p{Ll})/gu, '$1$2');
  const out: string[] = [];

  for (const rawLine of joined.split('\n')) {
    const line = rawLine.trim();
    if (!line || isHeadingLine(line)) continue;
    const guarded = line.replace(ABBREVIATIONS, (_m, abbr: string) => `${abbr}\u0001`);
    for (const piece of guarded.split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/u)) {
      const sentence = collapseWhitespace(piece.replace(/\u0001/g, '.'));
      if (sentence) out.push(sentence);
    }
  }
  return out;
}

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [])
    .map((t) => t.replace(/^['’-]+|['’-]+$/g, ''))
    .filter(Boolean);
}

export function contentTokens(text: string): string[] {
  return tokenize(text).filter((t) => !STOPWORDS.has(t) && t.length >= 3 && !/^\d+$/.test(t));
}

export function stripLeadingArticle(value: string): string {
  return value.replace(/^(the|a|an)\s+/i, '');
}

export function normalizeKey(value: string): string {
  return stripLeadingArticle(
    value
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  );
}

export function capitalizeFirst(value: string): string {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/** Stable FNV-1a hash so ids survive reloads and repeated generation. */
export function stableId(prefix: string, key: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${prefix}-${(hash >>> 0).toString(36)}`;
}

/** Deterministic pseudo-random sort key derived from an id (never Math.random). */
export function seededRank(key: string, salt = ''): number {
  let hash = 0x811c9dc5;
  const input = `${salt}|${key}`;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) / 0xffffffff;
}

export function isStopword(token: string): boolean {
  return STOPWORDS.has(token.toLowerCase());
}

export function startsWithPronoun(text: string): boolean {
  return PRONOUN_START.test(text.trim());
}

export function truncateWords(text: string, maxWords: number): string {
  const words = collapseWhitespace(text).split(' ');
  if (words.length <= maxWords) return collapseWhitespace(text).replace(/[.,;:]+$/, '');
  return `${words.slice(0, maxWords).join(' ').replace(/[,;:]+$/, '')}…`;
}

export function words(text: string): string[] {
  return collapseWhitespace(text).split(' ').filter(Boolean);
}

export function sentenceCaseTitle(value: string): string {
  return capitalizeFirst(stripLeadingArticle(value).replace(/^[\s"'“”‘’([-]+/, '').replace(/[\s"'“”‘’)\],;:.]+$/, '').trim());
}
