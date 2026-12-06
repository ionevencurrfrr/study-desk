import {parseCardsFromNotes} from './StudySetsPanel';

export interface SourcePage {label: string; text: string}
export interface DraftCard {prompt: string; answer: string; source: string; excerpt: string}
export type OutputKind = 'flashcards' | 'quiz' | 'guide';

/** Split a PPTX page into slide text and its speaker notes (if any). */
export function splitSpeakerNotes(text: string): {body: string; notes: string} {
  const marker = text.indexOf('\n\nSpeaker notes:\n');
  if (marker < 0) return {body: text, notes: ''};
  return {body: text.slice(0, marker), notes: text.slice(marker + '\n\nSpeaker notes:\n'.length)};
}

/**
 * Deterministic, source-grounded draft: only explicit "term: definition" style
 * lines become cards, each keeping the page/slide label and the exact line it
 * came from. Nothing is invented — lines without a separator are skipped and
 * counted. Speaker notes are excluded unless the teacher opts in.
 */
export function buildDraft(pages: SourcePage[], {includeNotes = false} = {}): {cards: DraftCard[]; skipped: number; notesFound: boolean} {
  const cards: DraftCard[] = [];
  const seen = new Set<string>();
  let skipped = 0, notesFound = false;
  for (const page of pages) {
    const {body, notes} = splitSpeakerNotes(page.text);
    if (notes.trim()) notesFound = true;
    const parts: [string, string][] = [[page.label, body]];
    if (includeNotes && notes.trim()) parts.push([`${page.label} · speaker notes`, notes]);
    for (const [source, text] of parts) {
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        const parsed = parseCardsFromNotes(line);
        if (!parsed.cards.length) { skipped += 1; continue; }
        const card = parsed.cards[0];
        const key = card.prompt.toLowerCase();
        if (seen.has(key)) { skipped += 1; continue; }
        seen.add(key);
        cards.push({prompt: card.prompt, answer: card.answer, source, excerpt: line});
      }
    }
  }
  return {cards, skipped, notesFound};
}

/** Plain-text study guide from reviewed cards (for the assignment instructions). */
export function studyGuideText(title: string, cards: DraftCard[]): string {
  return [`Study guide: ${title}`, '', ...cards.map((c, i) => `${i + 1}. ${c.prompt} — ${c.answer}`), '', 'Explain each idea in your own words.'].join('\n').slice(0, 4000);
}
