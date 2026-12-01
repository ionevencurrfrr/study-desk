import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { VaultError } from './errors';
import type { KdfParams } from './crypto';

export const DB_NAME = 'study-desk-vaults';
export const STORE_NAME = 'vaults';
export const DB_VERSION = 1;

/**
 * The only data IndexedDB holds. Study content lives exclusively in `ciphertext`;
 * the remaining fields are opaque metadata needed to list and decrypt a vault.
 */
export interface StoredVault {
  id: string;
  icon: string;
  updatedAt: number;
  schemaVersion: 1;
  salt: Uint8Array;
  iv: Uint8Array;
  ciphertext: Uint8Array;
  kdf: KdfParams;
}

interface VaultDatabase extends DBSchema {
  vaults: {
    key: string;
    value: StoredVault;
    indexes: { 'by-updated': number };
  };
}

let connection: Promise<IDBPDatabase<VaultDatabase>> | undefined;

export function storageError(error: unknown): VaultError {
  if (error instanceof VaultError) return error;
  const name = typeof error === 'object' && error !== null ? (error as { name?: string }).name : '';
  if (name === 'QuotaExceededError') {
    return new VaultError(
      'quota-exceeded',
      'This browser has no room left for another profile. Free space or export a backup, then delete a profile.',
    );
  }
  if (name === 'SecurityError' || name === 'InvalidStateError' || name === 'NotSupportedError') {
    return new VaultError(
      'storage-unavailable',
      'Local encrypted storage is unavailable in this browser context.',
    );
  }
  return new VaultError('storage-unavailable', 'Local encrypted storage could not be opened.');
}

export function vaultDb(): Promise<IDBPDatabase<VaultDatabase>> {
  if (!connection) {
    connection = openDB<VaultDatabase>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex('by-updated', 'updatedAt');
        }
      },
    }).catch((error: unknown) => {
      connection = undefined;
      throw storageError(error);
    });
  }
  return connection;
}

/** Used by tests and by lock flows that must drop the database handle. */
export async function closeVaultDb(): Promise<void> {
  const pending = connection;
  connection = undefined;
  if (!pending) return;
  try {
    (await pending).close();
  } catch {
    // A failed open has nothing to close.
  }
}

export async function readVaultRecord(id: string): Promise<StoredVault | undefined> {
  try {
    const db = await vaultDb();
    return await db.get(STORE_NAME, id);
  } catch (error) {
    throw storageError(error);
  }
}

export async function readAllVaultRecords(): Promise<StoredVault[]> {
  try {
    const db = await vaultDb();
    return await db.getAll(STORE_NAME);
  } catch (error) {
    throw storageError(error);
  }
}

export async function writeVaultRecord(record: StoredVault): Promise<void> {
  try {
    const db = await vaultDb();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    await tx.store.put(record);
    await tx.done;
  } catch (error) {
    throw storageError(error);
  }
}

export async function removeVaultRecord(id: string): Promise<void> {
  try {
    const db = await vaultDb();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    await tx.store.delete(id);
    await tx.done;
  } catch (error) {
    throw storageError(error);
  }
}

export async function removeAllVaultRecords(): Promise<void> {
  try {
    const db = await vaultDb();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    await tx.store.clear();
    await tx.done;
  } catch (error) {
    throw storageError(error);
  }
}
