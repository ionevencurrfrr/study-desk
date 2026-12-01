import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import {
  ExtractionError, extractFiles, extractPastedText,
} from '../index.ts';
import { entries, fixtureFile, makeDocx } from './helper.ts';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

describe('pasted text', () => {
  it('normalises line endings and uses a stable label', () => {
    const result = extractPastedText('  First line\r\n\r\n\r\nSecond line  ', '  My notes  ');
    expect(result.kind).toBe('text');
    expect(result.name).toBe('My notes');
    expect(result.pages).toEqual([
      { number: 1, label: 'Pasted text', text: 'First line\n\nSecond line' },
    ]);
    expect(result.warnings).toEqual([]);
  });

  it('defaults the name and rejects empty input explicitly', () => {
    expect(extractPastedText('hello').name).toBe('Pasted text');
    expect(() => extractPastedText(' \n\t ')).toThrowError(/no text/i);
  });

  it('rejects oversized text instead of truncating it', () => {
    try {
      extractPastedText('x'.repeat(2_000_001));
      throw new Error('should not reach');
    } catch (error) {
      expect(error).toBeInstanceOf(ExtractionError);
      expect((error as ExtractionError).code).toBe('too-large');
      expect((error as Error).message).toMatch(/2,000,000/);
    }
  });
});

describe('DOCX extraction', () => {
  it('reads real paragraphs, tables and heading-based sections', async () => {
    const out = await extractFiles([await fixtureFile('ecosystems.docx')]);
    expect(out).toHaveLength(1);
    const docx = out[0];
    expect(docx.kind).toBe('docx');
    expect(docx.pages.map((p) => p.number)).toEqual([1, 2, 3]);
    expect(docx.pages.map((p) => p.label)).toEqual([
      'Ecosystems Study Notes', 'Producers capture sunlight', 'Consumers depend on producers',
    ]);
    expect(docx.pages[0].text).toContain('Energy flows through ecosystems');
    expect(docx.pages[2].text).toContain('Where an organism lives');
    expect(docx.pages[2].text).toContain('Food webs are more realistic');
    expect(docx.warnings.join(' ')).toMatch(/DOCX has no fixed pages/i);
  });

  it('rejects XML containing a DOCTYPE instead of resolving entities', async () => {
    const xml = `<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><w:document ${NS}><w:body><w:p><w:r><w:t>&e;</w:t></w:r></w:p></w:body></w:document>`;
    const file = new File([makeDocx(xml) as BlobPart], 'entity.docx');
    await expect(extractFiles([file])).rejects.toMatchObject({ code: 'invalid' });
    await expect(extractFiles([file])).rejects.toThrow(/document type declaration/i);
  });

  it('refuses oversized archive entries and excessive entry counts', async () => {
    const bomb = zipSync({
      'word/document.xml': new Uint8Array(49 * 1024 * 1024),
    });
    await expect(extractFiles([new File([bomb as BlobPart], 'bomb.docx')]))
      .rejects.toThrow(/internal file larger than/i);

    const many = entries(4005);
    await expect(extractFiles([new File([many as BlobPart], 'many.docx')]))
      .rejects.toThrow(/more than 4000 internal files/i);
  }, 60000);
});

describe('PPTX extraction', () => {
  it('uses presentation order, real slide numbers and speaker notes', async () => {
    const [deck] = await extractFiles([await fixtureFile('physics.pptx')]);
    expect(deck.kind).toBe('pptx');
    expect(deck.pages.map((p) => p.number)).toEqual([1, 2, 3]);
    expect(deck.pages[0].label).toBe('Slide 1 — Second slide: Forces');
    expect(deck.pages[0].text).toContain('A force changes motion.');
    expect(deck.pages[1].label).toBe('Slide 2 — Third slide: Energy');
    expect(deck.pages[2].label).toBe('Slide 3 — First slide: Matter');
    expect(deck.pages[2].text).toContain('Speaker notes:');
    expect(deck.pages[2].text).toContain('Mention that matter is conserved.');
    expect(deck.warnings.join(' ')).toMatch(/Speaker notes are included/i);
  });
});

describe('multi-file queue, progress and unsupported types', () => {
  it('extracts a batch sequentially with monotonic progress ending at 1', async () => {
    const files = [
      await fixtureFile('ecosystems.docx'),
      await fixtureFile('physics.pptx'),
      new File(['A short note about tides.'], 'tides.txt', { type: 'text/plain' }),
    ];
    const progress: { file: string; stage: string; fraction: number }[] = [];
    const out = await extractFiles(files, (p) => progress.push(p));
    expect(out.map((f) => f.kind)).toEqual(['docx', 'pptx', 'text']);
    expect(out[2].pages[0].text).toBe('A short note about tides.');
    expect(progress.length).toBeGreaterThan(5);
    expect(progress[0].fraction).toBe(0);
    expect(progress.at(-1)?.fraction).toBe(1);
    expect(progress.at(-1)?.stage).toBe('Done');
    for (let i = 1; i < progress.length; i += 1) {
      expect(progress[i].fraction).toBeGreaterThanOrEqual(progress[i - 1].fraction);
    }
    expect(new Set(progress.map((p) => p.file))).toEqual(new Set(files.map((f) => f.name)));
  });

  it('aborts before reading when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      extractFiles([await fixtureFile('ecosystems.docx')], undefined, controller.signal),
    ).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('gives an explicit legacy .doc/.ppt error with an export path', async () => {
    await expect(extractFiles([await fixtureFile('legacy.doc')])).rejects.toThrow(
      /legacy Word \.doc files are not supported.*\.docx or PDF/i,
    );
    await expect(extractFiles([await fixtureFile('legacy.ppt')])).rejects.toThrow(
      /legacy PowerPoint \.ppt files are not supported.*\.pptx or PDF/i,
    );
  });

  it('rejects unsupported and oversized files before reading them', async () => {
    await expect(extractFiles([new File(['x'], 'archive.zip')]))
      .rejects.toMatchObject({ code: 'unsupported' });
    const fake = new File(['x'], 'huge.pdf', { type: 'application/pdf' });
    Object.defineProperty(fake, 'size', { value: 31 * 1024 * 1024 });
    await expect(extractFiles([fake])).rejects.toThrow(/per-file limit is 30 MB/i);
  });
});
