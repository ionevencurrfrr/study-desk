import type { StudyData } from '../types';
import { VaultError } from './errors';
import {
  KDF_DEFAULT_ITERATIONS,
  KDF_MAX_ITERATIONS,
  KDF_MIN_ITERATIONS,
  SALT_BYTES,
  IV_BYTES,
  assertPassphrase,
  bytesToText,
  decryptBytes,
  deriveVaultKey,
  encryptBytes,
  randomBytes,
  randomVaultId,
  textToBytes,
  toBase64,
  vaultAdditionalData,
} from './crypto';
import {
  readAllVaultRecords,
  readVaultRecord,
  removeAllVaultRecords,
  removeVaultRecord,
  writeVaultRecord,
  type StoredVault,
} from './db';
import { parseVaultEnvelope, validateStudyData } from './validate';

export { VaultError } from './errors';

/**
 * Encrypted local profiles backed by IndexedDB.
 *
 * Each vault is one AES-GCM ciphertext of the entire StudyData object. The passphrase
 * derives a non-extractable key with PBKDF2 (run only on create/unlock/import). Keys are
 * returned to the caller and never cached, persisted, or written to storage. Import always
 * creates a fresh id, salt, and nonce, so it cannot overwrite an existing profile.
 */

const DEFAULT_ICON = 'notebook';
const SAFE_VAULT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_CIPHERTEXT_BYTES = 80_000_000;

export interface CreateVaultResult {
  id: string;
  key: CryptoKey;
}

export interface UnlockedVault {
  key: CryptoKey;
  data: StudyData;
}

export interface VaultSummary {
  id: string;
  icon: string;
  updatedAt: number;
}

function cleanIcon(icon: unknown): string {
  if (icon === undefined) return DEFAULT_ICON;
  if (typeof icon !== 'string' || icon.length === 0 || icon.length > 100) {
    throw new VaultError('invalid-data', 'Vault icon must be 1–100 characters.');
  }
  if (/[\u0000-\u001f\u007f]/.test(icon)) {
    throw new VaultError('invalid-data', 'Vault icon contains control characters.');
  }
  return icon;
}

function requireVaultId(id: unknown): string {
  if (typeof id !== 'string' || !SAFE_VAULT_ID.test(id)) {
    throw new VaultError('not-found', 'This local profile does not exist.');
  }
  return id;
}

function asBytes(value: unknown): Uint8Array | undefined {
  if (value instanceof Uint8Array) return value;
  // IndexedDB may hand back typed arrays from another realm (tests, workers, iframes).
  if (ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === '[object Uint8Array]') {
    const view = value as Uint8Array;
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    return copy;
  }
  return undefined;
}

function validateStoredRecord(record: StoredVault): StoredVault {
  if (!record || typeof record !== 'object') {
    throw new VaultError('tampered', 'Stored vault is damaged.');
  }
  if (record.schemaVersion !== 1) {
    throw new VaultError('unsupported-version', 'This stored vault version is not supported.');
  }
  if (typeof record.id !== 'string' || !SAFE_VAULT_ID.test(record.id)) {
    throw new VaultError('tampered', 'Stored vault identifier is damaged.');
  }
  const salt = asBytes(record.salt);
  const iv = asBytes(record.iv);
  const ciphertext = asBytes(record.ciphertext);
  if (!salt || salt.byteLength !== SALT_BYTES) {
    throw new VaultError('tampered', 'Stored vault salt is damaged.');
  }
  if (!iv || iv.byteLength !== IV_BYTES) {
    throw new VaultError('tampered', 'Stored vault nonce is damaged.');
  }
  if (
    !ciphertext ||
    ciphertext.byteLength <= 16 ||
    ciphertext.byteLength > MAX_CIPHERTEXT_BYTES
  ) {
    throw new VaultError('tampered', 'Stored vault contents are damaged.');
  }
  const kdf = record.kdf;
  if (
    !kdf ||
    kdf.name !== 'PBKDF2' ||
    kdf.hash !== 'SHA-256' ||
    !Number.isInteger(kdf.iterations) ||
    kdf.iterations < KDF_MIN_ITERATIONS ||
    kdf.iterations > KDF_MAX_ITERATIONS
  ) {
    throw new VaultError('unsupported-version', 'Stored vault settings are not supported.');
  }
  return { ...record, salt, iv, ciphertext };
}

function assertAesKey(key: unknown): asserts key is CryptoKey {
  const candidate = key as CryptoKey | undefined;
  if (
    !candidate ||
    typeof candidate !== 'object' ||
    candidate.type !== 'secret' ||
    candidate.algorithm?.name !== 'AES-GCM' ||
    candidate.extractable !== false
  ) {
    throw new VaultError('invalid-key', 'This profile key cannot unlock its vault.');
  }
}

async function freshVaultId(): Promise<string> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const id = randomVaultId();
    if (!(await readVaultRecord(id))) return id;
  }
  throw new VaultError('storage-unavailable', 'Could not allocate a new profile identifier.');
}

export async function createVault(
  passphrase: string,
  data: StudyData,
  icon?: string,
): Promise<CreateVaultResult> {
  assertPassphrase(passphrase);
  const clean = validateStudyData(data);
  const normalizedIcon = cleanIcon(icon);
  const salt = randomBytes(SALT_BYTES);
  const key = await deriveVaultKey(passphrase, salt, KDF_DEFAULT_ITERATIONS);
  const id = await freshVaultId();
  const payload = textToBytes(JSON.stringify(clean));
  const { iv, ciphertext } = await encryptBytes(key, payload, vaultAdditionalData(id));
  await writeVaultRecord({
    id,
    icon: normalizedIcon,
    updatedAt: Date.now(),
    schemaVersion: 1,
    salt,
    iv,
    ciphertext,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: KDF_DEFAULT_ITERATIONS },
  });
  return { id, key };
}

export async function listVaults(): Promise<VaultSummary[]> {
  const records = await readAllVaultRecords();
  return records
    .filter((record) => record && typeof record.id === 'string')
    .map((record) => ({
      id: record.id,
      icon: typeof record.icon === 'string' ? record.icon : DEFAULT_ICON,
      updatedAt: typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
        ? record.updatedAt
        : 0,
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}

export async function unlockVault(id: string, passphrase: string): Promise<UnlockedVault> {
  const vaultId = requireVaultId(id);
  assertPassphrase(passphrase);
  const stored = await readVaultRecord(vaultId);
  if (!stored) throw new VaultError('not-found', 'This local profile does not exist.');
  const record = validateStoredRecord(stored);
  const key = await deriveVaultKey(passphrase, record.salt, record.kdf.iterations);
  const plaintext = await decryptBytes(
    key,
    record.iv,
    record.ciphertext,
    vaultAdditionalData(vaultId),
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytesToText(plaintext));
  } catch (error) {
    if (error instanceof VaultError) throw error;
    throw new VaultError('invalid-data', 'Stored study data is not valid JSON.');
  }
  return { key, data: validateStudyData(parsed) };
}

export async function saveVault(id: string, key: CryptoKey, data: StudyData): Promise<void> {
  const vaultId = requireVaultId(id);
  assertAesKey(key);
  const clean = validateStudyData(data);
  const stored = await readVaultRecord(vaultId);
  if (!stored) throw new VaultError('not-found', 'This local profile does not exist.');
  const record = validateStoredRecord(stored);

  // Verify the supplied in-memory key actually unlocks this vault before overwriting it.
  try {
    await decryptBytes(key, record.iv, record.ciphertext, vaultAdditionalData(vaultId));
  } catch (error) {
    if (error instanceof VaultError && error.code === 'invalid-passphrase') {
      throw new VaultError('invalid-key', 'This profile key does not unlock its vault.');
    }
    throw error;
  }

  const payload = textToBytes(JSON.stringify(clean));
  const { iv, ciphertext } = await encryptBytes(key, payload, vaultAdditionalData(vaultId));
  await writeVaultRecord({
    ...record,
    updatedAt: Math.max(Date.now(), record.updatedAt + 1),
    iv,
    ciphertext,
  });
}

export async function deleteVault(id: string): Promise<void> {
  await removeVaultRecord(requireVaultId(id));
}

export async function exportVault(id: string): Promise<string> {
  const vaultId = requireVaultId(id);
  const stored = await readVaultRecord(vaultId);
  if (!stored) throw new VaultError('not-found', 'This local profile does not exist.');
  const record = validateStoredRecord(stored);
  return JSON.stringify({
    format: 'study-desk-vault',
    envelopeVersion: 1,
    schemaVersion: 1,
    id: record.id,
    icon: record.icon,
    updatedAt: record.updatedAt,
    salt: toBase64(record.salt),
    iv: toBase64(record.iv),
    ciphertext: toBase64(record.ciphertext),
    kdf: record.kdf,
  });
}

export async function importVault(
  json: string,
  passphrase: string,
): Promise<UnlockedVault & { id: string }> {
  assertPassphrase(passphrase);
  let envelope;
  try {
    envelope = parseVaultEnvelope(json);
  } catch (error) {
    if (error instanceof VaultError && error.code === 'invalid-data') {
      throw new VaultError('invalid-import', 'Encrypted backup is malformed.');
    }
    throw error;
  }
  const sourceKey = await deriveVaultKey(passphrase, envelope.salt, envelope.kdf.iterations);
  const plaintext = await decryptBytes(
    sourceKey,
    envelope.iv,
    envelope.ciphertext,
    vaultAdditionalData(envelope.id),
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytesToText(plaintext));
  } catch (error) {
    if (error instanceof VaultError) throw error;
    throw new VaultError('invalid-data', 'Encrypted backup contents are not valid JSON.');
  }
  const data = validateStudyData(parsed);

  // Fresh id, salt, nonce and ciphertext: imports never overwrite an existing vault and
  // never reuse a nonce. Nothing is written until every check above has passed.
  const id = await freshVaultId();
  const salt = randomBytes(SALT_BYTES);
  const key = await deriveVaultKey(passphrase, salt, KDF_DEFAULT_ITERATIONS);
  const payload = textToBytes(JSON.stringify(data));
  const { iv, ciphertext } = await encryptBytes(key, payload, vaultAdditionalData(id));
  await writeVaultRecord({
    id,
    icon: cleanIcon(envelope.icon),
    updatedAt: Date.now(),
    schemaVersion: 1,
    salt,
    iv,
    ciphertext,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: KDF_DEFAULT_ITERATIONS },
  });
  return { id, key, data };
}

export async function clearAllVaults(): Promise<void> {
  await removeAllVaultRecords();
}
