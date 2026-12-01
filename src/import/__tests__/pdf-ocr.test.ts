// @vitest-environment node
import { afterAll, describe, expect, it } from 'vitest';
import { extractFiles, terminateOcr } from '../index.ts';
import { fixtureFile } from './helper.ts';

afterAll(async () => {
  await terminateOcr();
});

function words(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

describe('PDF extraction', () => {
  it('extracts real text and page numbers from a text PDF', async () => {
    const [file] = await extractFiles([await fixtureFile('text.pdf')]);
    expect(file.kind).toBe('pdf');
    expect(file.pages).toHaveLength(2);
    expect(file.pages.map((p) => [p.number, p.label])).toEqual([[1, 'Page 1'], [2, 'Page 2']]);
    expect(file.pages[0].text).toContain('Photosynthesis and plant energy');
    expect(file.pages[0].text).toContain('Chlorophyll absorbs light');
    expect(file.pages[1].text).toContain('Cellular respiration');
    expect(file.pages[0].confidence).toBeUndefined();
  }, 60000);

  it('detects a scanned PDF with no text layer (OCR is skipped in Node)', async () => {
    const file = await fixtureFile('scanned.pdf');
    await expect(extractFiles([file])).rejects.toMatchObject({ code: 'no-text' });
    await expect(extractFiles([file])).rejects.toThrow(/Scanned-PDF OCR runs in the browser/i);
  }, 60000);
});

describe('image OCR (real Tesseract worker, Node)', () => {
  it('recognises printed text in a PNG and reports confidence', async () => {
    const stages: string[] = [];
    const [file] = await extractFiles(
      [await fixtureFile('water-cycle.png', 'image/png')],
      (p) => stages.push(p.stage),
    );
    expect(file.kind).toBe('image');
    expect(file.pages).toHaveLength(1);
    expect(file.pages[0].label).toBe('Image');
    const text = words(file.pages[0].text);
    expect(text).toMatch(/water cycle/);
    expect(text).toMatch(/evaporation/);
    expect(text).toMatch(/condensation/);
    expect(file.pages[0].confidence).toBeGreaterThan(50);
    expect(file.pages[0].confidence).toBeLessThanOrEqual(100);
    expect(file.warnings.join(' ')).toMatch(/handwriting/i);
    expect(stages.some((s) => /OCR/i.test(s))).toBe(true);
  }, 120000);

  it('cancels an in-flight OCR job', async () => {
    const controller = new AbortController();
    const promise = extractFiles(
      [await fixtureFile('water-cycle.png', 'image/png')],
      undefined,
      controller.signal,
    );
    setTimeout(() => controller.abort(), 60);
    await expect(promise).rejects.toMatchObject({ code: 'cancelled' });
    await terminateOcr();
  }, 120000);
});
