import { VaultError } from './errors';

/**
 * Encryption primitives for local vaults.
 *
 * - PBKDF2-SHA-256, 16-byte random salt, bounded iteration count.
 * - AES-GCM-256, 12-byte random nonce, 128-bit tag.
 * - Keys are non-extractable and exist only in memory; nothing here caches them.
 *
 * Passphrases are never stored, logged, or included in error messages.
 * PBKDF2 is intentionally only run on create/unlock/import, never on save or list.
 */

export const SALT_BYTES = 16;
export const IV_BYTES = 12;
export const KDF_MIN_ITERATIONS = 100_000;
export const KDF_MAX_ITERATIONS = 600_000;
export const KDF_DEFAULT_ITERATIONS = 210_000;
export const PASSPHRASE_MIN = 8;
export const PASSPHRASE_MAX = 1024;
export const AES_KEY_BITS = 256;

const encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

/** TS 7 types Uint8Array as ArrayBufferLike; WebCrypto accepts any ArrayBuffer view. */
function bufferSource(bytes: Uint8Array): BufferSource {
  return bytes as unknown as BufferSource;
}

export interface KdfParams {
  name: 'PBKDF2';
  hash: 'SHA-256';
  iterations: number;
}

export function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.importKey !== 'function' || typeof subtle.deriveKey !== 'function') {
    throw new VaultError(
      'unsupported-crypto',
      'This browser cannot encrypt local profiles. Use a current browser over HTTPS or localhost.',
    );
  }
  return subtle;
}

export function assertPassphrase(passphrase: unknown): asserts passphrase is string {
  if (typeof passphrase !== 'string') {
    throw new VaultError('invalid-passphrase', 'Passphrase must be text.');
  }
  if (passphrase.length < PASSPHRASE_MIN) {
    throw new VaultError('invalid-passphrase', `Use at least ${PASSPHRASE_MIN} characters.`);
  }
  if (passphrase.length > PASSPHRASE_MAX) {
    throw new VaultError('invalid-passphrase', `Use at most ${PASSPHRASE_MAX} characters.`);
  }
}

export function assertIterations(iterations: unknown): asserts iterations is number {
  if (
    typeof iterations !== 'number' ||
    !Number.isInteger(iterations) ||
    iterations < KDF_MIN_ITERATIONS ||
    iterations > KDF_MAX_ITERATIONS
  ) {
    throw new VaultError('unsupported-version', 'Unsupported vault key-derivation settings.');
  }
}

export function randomBytes(length: number): Uint8Array {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi?.getRandomValues) {
    throw new VaultError('unsupported-crypto', 'Secure random numbers are unavailable in this browser.');
  }
  return cryptoApi.getRandomValues(new Uint8Array(length));
}

export function randomVaultId(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }
  const bytes = randomBytes(16);
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function deriveVaultKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  assertPassphrase(passphrase);
  assertIterations(iterations);
  if (!(salt instanceof Uint8Array) || salt.byteLength !== SALT_BYTES) {
    throw new VaultError('tampered', 'Vault salt is damaged.');
  }
  const subtle = getSubtle();
  const material = await subtle.importKey('raw', bufferSource(encoder.encode(passphrase)), 'PBKDF2', false, [
    'deriveKey',
  ]);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt: bufferSource(salt), iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: AES_KEY_BITS },
    false,
    ['encrypt', 'decrypt'],
  );
}

export function vaultAdditionalData(vaultId: string): Uint8Array {
  return encoder.encode(`study-desk-vault:v1:${vaultId}`);
}

export async function encryptBytes(
  key: CryptoKey,
  plaintext: Uint8Array,
  additionalData: Uint8Array,
): Promise<{ iv: Uint8Array; ciphertext: Uint8Array }> {
  const subtle = getSubtle();
  const iv = randomBytes(IV_BYTES);
  const ciphertext = new Uint8Array(
    await subtle.encrypt(
      { name: 'AES-GCM', iv: bufferSource(iv), additionalData: bufferSource(additionalData), tagLength: 128 },
      key,
      bufferSource(plaintext),
    ),
  );
  return { iv, ciphertext };
}

export async function decryptBytes(
  key: CryptoKey,
  iv: Uint8Array,
  ciphertext: Uint8Array,
  additionalData: Uint8Array,
): Promise<Uint8Array> {
  if (!(iv instanceof Uint8Array) || iv.byteLength !== IV_BYTES) {
    throw new VaultError('tampered', 'Vault nonce is damaged.');
  }
  if (!(ciphertext instanceof Uint8Array) || ciphertext.byteLength <= 16) {
    throw new VaultError('tampered', 'Vault ciphertext is damaged.');
  }
  const subtle = getSubtle();
  try {
    return new Uint8Array(
      await subtle.decrypt(
        { name: 'AES-GCM', iv: bufferSource(iv), additionalData: bufferSource(additionalData), tagLength: 128 },
        key,
        bufferSource(ciphertext),
      ),
    );
  } catch {
    // AES-GCM authenticates before releasing plaintext. A wrong passphrase and modified
    // ciphertext are cryptographically indistinguishable without weakening the design.
    throw new VaultError('invalid-passphrase', 'Incorrect passphrase or damaged vault data.');
  }
}

export function bytesToText(bytes: Uint8Array): string {
  try {
    return utf8Decoder.decode(bytes);
  } catch {
    throw new VaultError('tampered', 'Vault contents are not valid text.');
  }
}

export function textToBytes(text: string): Uint8Array {
  return encoder.encode(text);
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function fromBase64(value: unknown, field: string): Uint8Array {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0) {
    throw new VaultError('invalid-import', `Encrypted backup ${field} is invalid.`);
  }
  // Only standard base64 with correct padding; rejects data URLs and whitespace tricks.
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new VaultError('invalid-import', `Encrypted backup ${field} is invalid.`);
  }
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    throw new VaultError('invalid-import', `Encrypted backup ${field} is invalid.`);
  }
}
