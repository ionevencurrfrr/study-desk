/** Errors surfaced to the UI. No secret material or passphrases are ever included. */
export type VaultErrorCode =
  | 'invalid-passphrase'
  | 'invalid-data'
  | 'invalid-import'
  | 'unsupported-version'
  | 'tampered'
  | 'invalid-key'
  | 'not-found'
  | 'quota-exceeded'
  | 'storage-unavailable'
  | 'unsupported-crypto';

export class VaultError extends Error {
  readonly code: VaultErrorCode;

  constructor(code: VaultErrorCode, message: string) {
    super(message);
    this.name = 'VaultError';
    this.code = code;
  }
}
