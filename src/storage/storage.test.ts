import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudyData } from '../types';
import { DB_NAME, STORE_NAME } from './db';
import { VaultError } from './errors';
import { deriveVaultKey, encryptBytes, textToBytes, toBase64, vaultAdditionalData } from './crypto';
import {
  clearAllVaults,
  createVault,
  deleteVault,
  exportVault,
  importVault,
  listVaults,
  saveVault,
  unlockVault,
} from './index';

// Tests run against the real WebCrypto implementation provided by the environment;
// no crypto primitive is mocked anywhere in this suite.
beforeEach(async () => {
  await clearAllVaults();
});

function makeData(label = 'alice'): StudyData {
  return {
    schemaVersion: 1,
    profile: {
      grade: 'Grade 10',
      subjects: ['Biology', 'History'],
      challenges: ['attention'],
      preferences: ['short explanations'],
      explanation: 'simple',
      questionFormats: ['multiple-choice', 'true-false'],
      studyMinutes: 25,
      goals: `Pass the ${label} exam`,
      language: 'en',
      hintsFirst: true,
      repeat: 'normal',
      onboarded: true,
    },
    subjects: [{ id: 'sub-1', name: 'Biology', color: '#315be8' }],
    documents: [
      {
        id: 'doc-1',
        name: 'Cells.pdf',
        kind: 'pdf',
        subjectId: 'sub-1',
        pages: [
          { id: 'page-1', documentId: 'doc-1', number: 1, label: 'p. 1', text: `Cell membrane ${label}`, confidence: 0.98 },
        ],
        createdAt: 1_700_000_000_000,
        warnings: [],
      },
    ],
    concepts: [
      {
        id: 'con-1',
        documentId: 'doc-1',
        subjectId: 'sub-1',
        title: 'Cell membrane',
        definition: 'A selective barrier.',
        excerpt: `Cell membrane ${label}`,
        keywords: ['barrier', 'lipid'],
        sourcePageIds: ['page-1'],
        kind: 'definition',
        importance: 0.9,
      },
    ],
    progress: {
      'con-1': {
        conceptId: 'con-1',
        attempts: 3,
        correct: 2,
        streak: 1,
        difficulty: 4,
        dueAt: 1_700_100_000_000,
        lastSeen: 1_700_000_100_000,
        lastMistake: 'confused with wall',
      },
    },
    sessions: [
      {
        id: 'ses-1',
        mode: 'flashcards',
        subjectId: 'sub-1',
        startedAt: 1_700_000_000_000,
        endedAt: 1_700_000_120_000,
        seconds: 120,
        attempted: 3,
        correct: 2,
        conceptIds: ['con-1'],
      },
    ],
    tests: [{ id: 'test-1', title: 'Midterm', subjectId: 'sub-1', date: '2026-12-20' }],
    cardsReviewed: 3,
  };
}

async function rawRecords(): Promise<any[]> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
  try {
    return await new Promise<any[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onerror = () => reject(req.error);
      req.onsuccess = () => resolve(req.result as any[]);
    });
  } finally {
    db.close();
  }
}

async function expectVaultError(p: Promise<unknown>, code: VaultError['code']): Promise<void> {
  await expect(p).rejects.toBeInstanceOf(VaultError);
  await p.catch((e: VaultError) => expect(e.code).toBe(code));
}

describe('vault roundtrip and persistence', () => {
  it('creates, locks and unlocks with real AES-GCM while preserving every field', async () => {
    const data = makeData();
    const created = await createVault('correct horse battery', data, 'book');
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(created.key.type).toBe('secret');
    expect(created.key.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 });
    expect(created.key.extractable).toBe(false);

    const listed = await listVaults();
    expect(listed).toEqual([{ id: created.id, icon: 'book', updatedAt: expect.any(Number) }]);

    const restored = await unlockVault(created.id, 'correct horse battery');
    expect(restored.data).toEqual(data);
    expect(restored.key.type).toBe('secret');
  });

  it('persists across a simulated reload without storing keys', async () => {
    const data = makeData('reload');
    const { id } = await createVault('reload passphrase', data);

    vi.resetModules();
    const fresh = await import('./index');
    expect(await fresh.listVaults()).toHaveLength(1);
    const restored = await fresh.unlockVault(id, 'reload passphrase');
    expect(restored.data).toEqual(data);
    // A module reload cannot retain a key: another unlock must re-derive from the passphrase.
    expect(restored.key.extractable).toBe(false);
  });

  it('stores only opaque metadata and ciphertext, never study plaintext', async () => {
    await createVault('opaque metadata', makeData('secret-marker'));
    const records = await rawRecords();
    expect(records).toHaveLength(1);
    const record = records[0];
    expect(Object.keys(record).sort()).toEqual(
      ['ciphertext', 'icon', 'id', 'iv', 'kdf', 'schemaVersion', 'salt', 'updatedAt'].sort(),
    );
    expect(ArrayBuffer.isView(record.salt)).toBe(true);
    expect(record.salt.byteLength).toBe(16);
    expect(ArrayBuffer.isView(record.iv)).toBe(true);
    expect(record.iv.byteLength).toBe(12);
    expect(record.ciphertext.byteLength).toBeGreaterThan(16);
    expect(record.kdf).toMatchObject({ name: 'PBKDF2', hash: 'SHA-256' });
    expect(record.kdf.iterations).toBeGreaterThanOrEqual(100_000);
    expect(record.kdf.iterations).toBeLessThanOrEqual(600_000);
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain('secret-marker');
    expect(serialized).not.toContain('Cell membrane');
    expect(serialized).not.toContain('reload passphrase');
  });
});

describe('authentication failures', () => {
  it('rejects a wrong passphrase and keeps the vault readable with the right one', async () => {
    const data = makeData('wrong-pass');
    const { id } = await createVault('the right passphrase', data);
    await expectVaultError(unlockVault(id, 'the wrong passphrase'), 'invalid-passphrase');
    const restored = await unlockVault(id, 'the right passphrase');
    expect(restored.data).toEqual(data);
  });

  it('detects ciphertext tampering before returning any data', async () => {
    const data = makeData('tamper');
    const { id, key } = await createVault('tamper passphrase', data);
    const record = (await rawRecords())[0];
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => resolve(req.result);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const next = new Uint8Array(record.ciphertext);
      next[0] ^= 0xff;
      tx.objectStore(STORE_NAME).put({ ...record, ciphertext: next });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();

    // AEAD failure cannot distinguish a damaged ciphertext from a wrong passphrase;
    // both are rejected before any plaintext is released.
    await expectVaultError(unlockVault(id, 'tamper passphrase'), 'invalid-passphrase');
    await expectVaultError(saveVault(id, key, data), 'invalid-key');
    expect(await listVaults()).toHaveLength(1);
    await deleteVault(id);
    expect(await listVaults()).toHaveLength(0);
  });

  it('rejects short passphrases before any write', async () => {
    await expectVaultError(createVault('short', makeData()), 'invalid-passphrase');
    expect(await listVaults()).toEqual([]);
  });
});

describe('profile isolation', () => {
  it('keeps two vaults independently encrypted and unlockable', async () => {
    const first = makeData('alice');
    const second = makeData('bob');
    const a = await createVault('alice passphrase', first);
    const b = await createVault('bob passphrase', second);
    expect(a.id).not.toBe(b.id);
    // Keys are deliberately non-extractable; isolation is proven by behavior instead.
    expect(a.key).not.toBe(b.key);

    expect((await unlockVault(a.id, 'alice passphrase')).data).toEqual(first);
    expect((await unlockVault(b.id, 'bob passphrase')).data).toEqual(second);
    await expectVaultError(unlockVault(a.id, 'bob passphrase'), 'invalid-passphrase');

    const changed = makeData('bob changed');
    await saveVault(b.id, b.key, changed);
    expect((await unlockVault(a.id, 'alice passphrase')).data).toEqual(first);
    expect((await unlockVault(b.id, 'bob passphrase')).data).toEqual(changed);
  });

  it('deletes one vault and clears all without touching the others earlier', async () => {
    const a = await createVault('first passphrase', makeData('a'));
    const b = await createVault('second passphrase', makeData('b'));
    await deleteVault(a.id);
    expect((await listVaults()).map((v: { id: string }) => v.id)).toEqual([b.id]);
    await expectVaultError(unlockVault(a.id, 'first passphrase'), 'not-found');
    await clearAllVaults();
    expect(await listVaults()).toEqual([]);
    await expectVaultError(unlockVault(b.id, 'second passphrase'), 'not-found');
  });
});

describe('schema validation', () => {
  it.each([
    ['wrong schema version', (d: any) => { d.schemaVersion = 2; }],
    ['missing profile', (d: any) => { delete d.profile; }],
    ['bad enum', (d: any) => { d.profile.explanation = 'verbose'; }],
    ['non-finite number', (d: any) => { d.concepts[0].importance = Number.NaN; }],
    ['wrong page owner', (d: any) => { d.documents[0].pages[0].documentId = 7; }],
    ['oversized collection', (d: any) => { d.subjects = Array.from({ length: 201 }, (_, i) => ({ id: `s${i}`, name: 'x', color: '#000' })); }],
    ['oversized string', (d: any) => { d.profile.goals = 'x'.repeat(2001); }],
    ['unknown question kind', (d: any) => { d.profile.questionFormats = ['essay']; }],
    ['prototype-polluting key', (d: any) => { Object.defineProperty(d.progress, '__proto__', { value: { conceptId: 'x' }, enumerable: true }); }],
    ['non-array sessions', (d: any) => { d.sessions = {}; }],
  ])('rejects %s and writes nothing', async (_name, mutate) => {
    const data: any = makeData();
    mutate(data);
    await expectVaultError(createVault('validation passphrase', data), 'invalid-data');
    expect(await listVaults()).toEqual([]);
  });

  it('rejects a save that would corrupt an existing valid payload', async () => {
    const { id, key } = await createVault('save passphrase', makeData());
    const bad: any = makeData();
    bad.cardsReviewed = -1;
    await expectVaultError(saveVault(id, key, bad), 'invalid-data');
    expect((await unlockVault(id, 'save passphrase')).data.cardsReviewed).toBe(3);
  });
});

describe('encrypted export and import', () => {
  it('exports encrypted JSON and imports with a fresh id preserving all state', async () => {
    const data = makeData('roundtrip');
    const { id } = await createVault('export passphrase', data, 'notes');
    const envelope = await exportVault(id);
    expect(envelope).not.toContain('Cell membrane');
    expect(envelope).not.toContain('export passphrase');
    const parsed = JSON.parse(envelope);
    expect(parsed).toMatchObject({ format: 'study-desk-vault', envelopeVersion: 1, schemaVersion: 1, id });

    const imported = await importVault(envelope, 'export passphrase');
    expect(imported.id).not.toBe(id);
    expect(imported.data).toEqual(data);
    expect(imported.key.type).toBe('secret');
    expect(await listVaults()).toHaveLength(2);

    const importedReload = await unlockVault(imported.id, 'export passphrase');
    expect(importedReload.data).toEqual(data);
    expect((await unlockVault(id, 'export passphrase')).data).toEqual(data);
  });

  it('does not overwrite the original when the imported copy changes', async () => {
    const data = makeData('original');
    const { id } = await createVault('original passphrase', data);
    const envelope = await exportVault(id);
    const imported = await importVault(envelope, 'original passphrase');
    const changed = makeData('imported-changed');
    await saveVault(imported.id, imported.key, changed);
    expect((await unlockVault(id, 'original passphrase')).data).toEqual(data);
    expect((await unlockVault(imported.id, 'original passphrase')).data).toEqual(changed);
  });

  it('rejects wrong passphrase, tampered payloads, bad versions and malformed JSON without partial writes', async () => {
    const data = makeData('failed-import');
    const { id } = await createVault('source passphrase', data);
    const envelope = await exportVault(id);
    const parsed = JSON.parse(envelope);

    const flipped = { ...parsed, ciphertext: (parsed.ciphertext[0] === 'A' ? 'B' : 'A') + parsed.ciphertext.slice(1) };
    const badVersion = { ...parsed, envelopeVersion: 2 };
    const badKdf = { ...parsed, kdf: { ...parsed.kdf, iterations: 10_000_000 } };
    const badMeta = { ...parsed, id: '../../evil' };
    const cases: [string, string][] = [
      [envelope, 'wrong wrong wrong'],
      [JSON.stringify(flipped), 'source passphrase'],
      [JSON.stringify(badVersion), 'source passphrase'],
      [JSON.stringify(badKdf), 'source passphrase'],
      [JSON.stringify(badMeta), 'source passphrase'],
      ['{"format":"study-desk-vault"}', 'source passphrase'],
      ['not json at all', 'source passphrase'],
    ];

    for (const [json, passphrase] of cases) {
      await expect(importVault(json, passphrase)).rejects.toBeInstanceOf(VaultError);
      expect(await listVaults()).toHaveLength(1);
      expect((await unlockVault(id, 'source passphrase')).data).toEqual(data);
    }
  });

  it('rejects an authenticated but schema-invalid payload without writing anything', async () => {
    const { id } = await createVault('payload passphrase', makeData());
    const parsed = JSON.parse(await exportVault(id));
    const salt = Uint8Array.from(atob(parsed.salt), (c) => c.charCodeAt(0));
    const key = await deriveVaultKey('payload passphrase', salt, parsed.kdf.iterations);
    const invalid = makeData() as any;
    invalid.profile.explanation = 'verbose';
    const { iv, ciphertext } = await encryptBytes(
      key,
      textToBytes(JSON.stringify(invalid)),
      vaultAdditionalData(parsed.id),
    );
    const forged = JSON.stringify({
      ...parsed,
      iv: toBase64(iv),
      ciphertext: toBase64(ciphertext),
    });
    await expectVaultError(importVault(forged, 'payload passphrase'), 'invalid-data');
    expect(await listVaults()).toHaveLength(1);
    expect((await unlockVault(id, 'payload passphrase')).data).toEqual(makeData());
  });

  it('rejects an export request for a missing vault', async () => {
    await expectVaultError(exportVault('missing'), 'not-found');
  });
});
