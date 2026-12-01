import { strToU8, zipSync } from 'fflate';

const fsSpec: string = 'node:fs';
const pathSpec: string = 'node:path';

/** Read a binary fixture without requiring @types/node in the app tsconfig.
 * Resolve from the project root: Vite rewrites import.meta.url for helpers
 * imported by tests, so it is not a filesystem path there. */
export async function fixtureBytes(name: string): Promise<Uint8Array> {
  const [fs, path] = await Promise.all([
    import(/* @vite-ignore */ fsSpec) as Promise<{ readFileSync: (path: string) => Uint8Array }>,
    import(/* @vite-ignore */ pathSpec) as Promise<{ resolve: (...parts: string[]) => string }>,
  ]);
  const cwd = (globalThis as { process?: { cwd?: () => string } }).process?.cwd?.() ?? '.';
  return new Uint8Array(fs.readFileSync(path.resolve(cwd, 'src/import/fixtures', name)));
}

export async function fixtureFile(name: string, type = ''): Promise<File> {
  const bytes = await fixtureBytes(name);
  return new File([bytes as BlobPart], name, { type });
}

export function makeDocx(xml: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    'word/document.xml': strToU8(xml),
  });
}

export function entries(count: number): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  for (let i = 0; i < count; i += 1) files[`word/parts/part${i}.xml`] = strToU8('<x/>');
  return zipSync(files);
}
