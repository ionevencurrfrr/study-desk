// @vitest-environment node
import { describe, expect, it } from 'vitest';

const fsSpec: string = 'node:fs';
async function fs() {
  return (await import(/* @vite-ignore */ fsSpec)) as {
    readFileSync: (path: URL, encoding: 'utf8') => string;
    existsSync: (path: URL) => boolean;
    statSync: (path: URL) => { size: number };
  };
}


describe('self-hosted runtime assets', () => {
  it('has a manifest listing the PDF worker, OCR worker, LSTM core and English data', async () => {
    const fsd = await fs();
    const manifestUrl = new URL('../../../public/vendor/manifest.json', import.meta.url);
    expect(fsd.existsSync(manifestUrl)).toBe(true);
    const manifest = JSON.parse(fsd.readFileSync(manifestUrl, 'utf8')) as {
      files: { path: string; bytes: number; sha256: string }[];
      sources: { package: string; version: string }[];
      totalBytes: number;
    };
    const paths = manifest.files.map((f) => f.path);
    expect(paths).toContain('public/vendor/pdf/build/pdf.worker.min.mjs');
    expect(paths).toContain('public/vendor/tesseract/dist/worker.min.js');
    expect(paths).toContain('public/vendor/tesseract/core/tesseract-core-simd-lstm.wasm.js');
    expect(paths).toContain('public/vendor/tesseract/lang/4.0.0_best_int/eng.traineddata.gz');
    expect(paths.some((p) => /cmaps\/UniJIS-UCS2-H\.bcmap$/.test(p))).toBe(true);
    expect(paths.some((p) => /standard_fonts\/LiberationSans-Regular\.ttf$/.test(p))).toBe(true);
    expect(paths.some((p) => /wasm\/openjpeg\.wasm$/.test(p))).toBe(true);
    expect(manifest.totalBytes).toBeGreaterThan(20 * 1024 * 1024);
    for (const entry of manifest.files) {
      expect(entry.bytes).toBeGreaterThan(0);
      expect(entry.sha256).toMatch(/^[a-f0-9]{64}$/);
      const url = new URL(`../../../${entry.path}`, import.meta.url);
      expect(fsd.existsSync(url)).toBe(true);
      expect(fsd.statSync(url).size).toBe(entry.bytes);
    }
    expect(manifest.sources.map((s) => s.package)).toEqual([
      'pdfjs-dist', 'tesseract.js', 'tesseract.js-core', '@tesseract.js-data/eng',
    ]);
  });

  it('never points OCR or PDF loading at a CDN or remote lang data', async () => {
    const fsd = await fs();
    const ocr = fsd.readFileSync(new URL('../ocr.ts', import.meta.url), 'utf8');
    const pdf = fsd.readFileSync(new URL('../pdf.ts', import.meta.url), 'utf8');
    for (const source of [ocr, pdf]) {
      expect(source).not.toMatch(/cdn\.jsdelivr|unpkg\.com|tessdata\.projectnaptha/);
      expect(source).not.toMatch(/https?:\/\/(?!localhost)/);
    }
    expect(ocr).toContain("assetUrl('vendor/tesseract/dist/worker.min.js')");
    expect(ocr).toContain("assetUrl('vendor/tesseract/lang/4.0.0_best_int')");
    expect(ocr).toContain("assetUrl('vendor/tesseract/core')");
    expect(pdf).toContain("assetUrl('vendor/pdf/build/pdf.worker.min.mjs')");
    expect(pdf).toContain("assetUrl('vendor/pdf/cmaps/')");
  });

  it('never points OCR or PDF loading at an asset path that is not copied', async () => {
    const fsd = await fs();
    const manifest = JSON.parse(fsd.readFileSync(
      new URL('../../../public/vendor/manifest.json', import.meta.url), 'utf8',
    )) as { files: { path: string }[] };
    const paths = manifest.files.map((f) => f.path.replace(/^public\//, ''));
    for (const file of ['../ocr.ts', '../pdf.ts']) {
      const source = fsd.readFileSync(new URL(file, import.meta.url), 'utf8');
      for (const match of source.matchAll(/assetUrl\('([^']+)'\)/g)) {
        const ref = match[1];
        const found = ref.endsWith('/')
          ? paths.some((p) => p.startsWith(ref))
          : paths.includes(ref) || paths.some((p) => p.startsWith(`${ref}/`));
        expect(found, `${file} references missing asset ${ref}`).toBe(true);
      }
    }
  });
});
