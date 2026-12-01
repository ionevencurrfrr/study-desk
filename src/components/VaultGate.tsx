import { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  BookMarked,
  Compass,
  Download,
  HardDrive,
  KeyRound,
  Leaf,
  LoaderCircle,
  LockKeyhole,
  Notebook,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  UserRoundX,
} from 'lucide-react';
import type { StudyData } from '../types';
import { createStudyData, downloadText } from '../data';
import {
  deleteVault,
  exportVault,
  importVault,
  listVaults,
  unlockVault,
  createVault,
  VaultError,
  type VaultSummary,
} from '../storage';

export interface VaultGateProps {
  onOpen: (id: string, key: CryptoKey, data: StudyData) => void;
  onGuest: () => void;
}

type Action = 'unlock' | 'create' | 'import' | 'export' | 'delete' | null;

const ICONS = ['notebook', 'book', 'leaf', 'compass'] as const;
type IconName = (typeof ICONS)[number];

const ICON_COMPONENTS: Record<IconName, typeof Notebook> = {
  notebook: Notebook,
  book: BookMarked,
  leaf: Leaf,
  compass: Compass,
};

function isIconName(value: string): value is IconName {
  return (ICONS as readonly string[]).includes(value);
}

function friendlyError(error: unknown): string {
  if (error instanceof VaultError) {
    switch (error.code) {
      case 'invalid-passphrase':
        return error.message;
      case 'not-found':
        return 'That local profile is no longer on this device. Reload the profile list and try again.';
      case 'quota-exceeded':
        return 'This browser has no space left for the encrypted profile. Free some storage, then try again.';
      case 'storage-unavailable':
        return 'This browser could not open local storage. Private browsing or blocked site data can cause this.';
      case 'unsupported-crypto':
        return 'This browser does not provide the encryption this app needs. Try a current browser.';
      case 'invalid-import':
        return `${error.message} Choose the .json backup created by Study Desk and enter the passphrase used when it was exported.`;
      case 'tampered':
        return 'The encrypted profile could not be verified. It may have been changed or damaged, so it was left locked.';
      default:
        return error.message;
    }
  }
  return error instanceof Error ? error.message : 'Something went wrong. Nothing was opened.';
}

function formatDate(timestamp: number): string {
  if (!timestamp) return 'date unknown';
  return new Date(timestamp).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function ProfileIcon({ icon, size = 24 }: { icon: string; size?: number }) {
  const Icon = isIconName(icon) ? ICON_COMPONENTS[icon] : Notebook;
  return <Icon size={size} aria-hidden="true" />;
}

/**
 * Local profile gate. The gate never holds study data after handing it back to the
 * caller: the decrypted key and data travel to `onOpen` and the passphrase field is
 * cleared immediately. Passphrases are never stored or logged.
 */
export function VaultGate({ onOpen, onGuest }: VaultGateProps) {
  const [vaults, setVaults] = useState<VaultSummary[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [panel, setPanel] = useState<'create' | 'import' | 'backup' | 'delete' | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [icon, setIcon] = useState<IconName>('notebook');
  const [backupJson, setBackupJson] = useState('');
  const [backupName, setBackupName] = useState('');
  const [action, setAction] = useState<Action>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const alive = useRef(true);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    alive.current = true;
    void (async () => {
      try {
        const list = await listVaults();
        if (!alive.current) return;
        setVaults(list);
        setSelectedId((current) => current ?? list[0]?.id ?? null);
      } catch (loadError) {
        if (!alive.current) return;
        setVaults([]);
        setError(friendlyError(loadError));
      }
    })();
    return () => {
      alive.current = false;
    };
  }, []);

  const busy = action !== null;
  const selected = vaults?.find((vault) => vault.id === selectedId) ?? null;

  function resetForms() {
    setPassphrase('');
    setConfirm('');
    setError(null);
    setPanel(null);
    setBackupJson('');
    setBackupName('');
    if (fileInput.current) fileInput.current.value = '';
  }

  function chooseVault(id: string) {
    setSelectedId(id);
    setPassphrase('');
    setError(null);
    setNotice(null);
    setPanel(null);
  }

  function startPanel(next: 'create' | 'import') {
    setPanel(next);
    setPassphrase('');
    setConfirm('');
    setError(null);
    setNotice(null);
  }

  async function unlock() {
    if (!selected) {
      setError('Choose a local profile first.');
      return;
    }
    if (!passphrase) {
      setError('Enter the passphrase for this profile.');
      return;
    }
    setAction('unlock');
    setError(null);
    setNotice(null);
    try {
      const unlocked = await unlockVault(selected.id, passphrase);
      setPassphrase('');
      onOpen(selected.id, unlocked.key, unlocked.data);
    } catch (unlockError) {
      setError(friendlyError(unlockError));
    } finally {
      // Do not leave the passphrase in component state after any unlock attempt.
      setPassphrase('');
      if (alive.current) setAction(null);
    }
  }

  async function create() {
    if (passphrase.length < 8) {
      setError('Use a passphrase of at least 8 characters. Longer is stronger.');
      return;
    }
    if (passphrase !== confirm) {
      setError('The two passphrases do not match.');
      return;
    }
    setAction('create');
    setError(null);
    setNotice(null);
    try {
      // A new profile starts empty: no names, birthday, school or other identifying fields.
      const data = createStudyData();
      const created = await createVault(passphrase, data, icon);
      setPassphrase('');
      setConfirm('');
      onOpen(created.id, created.key, data);
    } catch (createError) {
      setError(friendlyError(createError));
    } finally {
      setPassphrase('');
      setConfirm('');
      if (alive.current) setAction(null);
    }
  }

  async function readBackup(file: File | undefined) {
    setError(null);
    setNotice(null);
    setBackupJson('');
    setBackupName('');
    if (!file) return;
    try {
      const text = await file.text();
      if (!alive.current) return;
      setBackupJson(text);
      setBackupName(file.name);
    } catch {
      if (alive.current) setError('That file could not be read. Choose the .json backup again.');
    }
  }

  async function restore() {
    if (!backupJson) {
      setError('Choose the encrypted .json backup first.');
      return;
    }
    if (!passphrase) {
      setError('Enter the passphrase that was used for this backup.');
      return;
    }
    setAction('import');
    setError(null);
    setNotice(null);
    try {
      const restored = await importVault(backupJson, passphrase);
      setPassphrase('');
      setBackupJson('');
      setBackupName('');
      onOpen(restored.id, restored.key, restored.data);
    } catch (restoreError) {
      setError(friendlyError(restoreError));
    } finally {
      setPassphrase('');
      if (alive.current) setAction(null);
    }
  }

  async function downloadBackup() {
    if (!selected) {
      setError('Choose a local profile to back up.');
      return;
    }
    if (!passphrase) {
      setError('Enter the passphrase to confirm this profile before exporting it.');
      return;
    }
    setAction('export');
    setError(null);
    setNotice(null);
    try {
      // Confirm the key opens this vault before exporting its ciphertext.
      await unlockVault(selected.id, passphrase);
      const json = await exportVault(selected.id);
      setPassphrase('');
      downloadText(json, `study-desk-encrypted-backup-${new Date().toISOString().slice(0, 10)}.json`);
      if (alive.current) {
        setNotice('Encrypted backup downloaded. Keep its passphrase safe — without it the file cannot be restored.');
      }
    } catch (exportError) {
      setError(friendlyError(exportError));
    } finally {
      setPassphrase('');
      if (alive.current) setAction(null);
    }
  }

  async function removeSelected() {
    if (!selected) return;
    setAction('delete');
    setError(null);
    setNotice(null);
    try {
      await deleteVault(selected.id);
      const list = await listVaults();
      if (!alive.current) return;
      setVaults(list);
      setSelectedId(list[0]?.id ?? null);
      setPanel(null);
      setPassphrase('');
      setNotice('The encrypted profile was deleted from this browser.');
    } catch (deleteError) {
      setError(friendlyError(deleteError));
    } finally {
      if (alive.current) setAction(null);
    }
  }

  return (
    <main className="vault-gate">
      <header className="vault-gate-header">
        <div className="vault-gate-brand">
          <BookOpen size={24} aria-hidden="true" />
          <span>Study Desk</span>
        </div>
        <p className="eyebrow">Small sessions. Big lightbulb moments.</p>
        <h1>Less staring.<br/><span>More knowing.</span></h1>
        <p className="vault-gate-intro">Turn your notes into flashcards, quizzes and your next “oh, I get it.”</p>
        <div className="welcome-actions"><button className="primary welcome-start" onClick={() => {startPanel('create');setTimeout(()=>document.querySelector('.vault-form')?.scrollIntoView({behavior:window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'start'}),30);}} disabled={busy}>Start studying <span aria-hidden="true">↗</span></button><p>Your own profile. Your progress, saved.</p></div>
        <div className="welcome-modes" aria-label="Study tools"><span className="mode-lilac"><BookMarked size={20}/>Flashcards</span><span className="mode-peach"><Notebook size={20}/>Quizzes</span><span className="mode-mint"><Compass size={20}/>Cram sessions</span></div>
      </header>

      <details className="save-explainer"><summary><ShieldCheck size={16}/>How your progress is saved</summary><p>Each profile saves its own material and progress on this browser. Choose your icon and unlock it when you return. No cloud sync: export a backup to move devices. On shared devices, lock when you finish. Keep your passphrase safe—there is no reset link.</p></details>

      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="status-banner" role="status">
          {notice}
        </div>
      )}

      <section className="vault-panel" aria-labelledby="profiles-heading" aria-busy={vaults === null || busy}>
        <div className="vault-panel-heading">
          <div>
            <h2 id="profiles-heading">Your study space</h2>
            <p className="muted">Pick your profile to continue where you left off.</p>
          </div>
          <button type="button" className="quiet" onClick={() => startPanel('import')} disabled={busy}>
            <Upload size={18} aria-hidden="true" /> Restore backup
          </button>
        </div>

        {vaults === null ? (
          <p className="muted vault-loading">
            <LoaderCircle size={18} aria-hidden="true" /> Reading local profiles…
          </p>
        ) : vaults.length === 0 ? (
          <div className="vault-empty">
            <HardDrive size={28} aria-hidden="true" />
            <h3>Make it yours.</h3>
            <p>One profile for each person. Notes, scores and review progress stay separate.</p>
          </div>
        ) : (
          <ul className="vault-list" aria-label="Encrypted local profiles">
            {vaults.map((vault) => (
              <li key={vault.id}>
                <button
                  type="button"
                  className={`vault-card ${vault.id === selectedId ? 'selected' : ''}`}
                  aria-pressed={vault.id === selectedId}
                  aria-label={`Local profile ${vault.icon}, updated ${formatDate(vault.updatedAt)}`}
                  onClick={() => chooseVault(vault.id)}
                  disabled={busy}
                >
                  <span className="vault-icon" aria-hidden="true">
                    <ProfileIcon icon={vault.icon} />
                  </span>
                  <span className="vault-meta">
                    <strong>Encrypted profile</strong>
                    <span>Updated {formatDate(vault.updatedAt)}</span>
                  </span>
                  <LockKeyhole size={18} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}

        {selected && panel === null && (
          <div className="vault-unlock">
            <h3>
              <KeyRound size={18} aria-hidden="true" /> Unlock selected profile
            </h3>
            <label className="field">
              Passphrase
              <input
                type="password"
                value={passphrase}
                autoComplete="current-password"
                onChange={(event) => {
                  setPassphrase(event.target.value);
                  setError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void unlock();
                  }
                }}
              />
            </label>
            <div className="vault-actions">
              <button type="button" className="primary" onClick={() => void unlock()} disabled={busy}>
                {action === 'unlock' ? (
                  <>
                    <LoaderCircle size={18} className="spin" aria-hidden="true" /> Unlocking…
                  </>
                ) : (
                  'Unlock profile'
                )}
              </button>
              <button
                type="button"
                className="quiet"
                onClick={() => {
                  setPanel('backup');
                  setPassphrase('');
                  setConfirm('');
                  setError(null);
                  setNotice(null);
                }}
                disabled={busy}
              >
                <Download size={18} aria-hidden="true" /> Encrypted backup
              </button>
              <button
                type="button"
                className="quiet danger"
                onClick={() => {
                  setPanel('delete');
                  setPassphrase('');
                  setError(null);
                  setNotice(null);
                }}
                disabled={busy}
              >
                <Trash2 size={18} aria-hidden="true" /> Delete this profile
              </button>
            </div>
          </div>
        )}

        {panel === 'backup' && selected && (
          <form
            className="vault-form"
            onSubmit={(event) => {
              event.preventDefault();
              void downloadBackup();
            }}
          >
            <h3>Back up this encrypted profile</h3>
            <p className="field-hint">
              The download stays encrypted with this profile&apos;s passphrase. No study text is included in
              the filename.
            </p>
            <label className="field">
              Passphrase
              <input
                type="password"
                value={passphrase}
                autoComplete="current-password"
                onChange={(event) => setPassphrase(event.target.value)}
              />
            </label>
            <div className="vault-actions">
              <button type="submit" className="primary" disabled={busy}>
                {action === 'export' ? 'Preparing encrypted backup…' : 'Download encrypted backup'}
              </button>
              <button type="button" className="quiet" onClick={resetForms} disabled={busy}>
                Cancel
              </button>
            </div>
          </form>
        )}

        {panel === 'delete' && selected && (
          <div className="vault-form vault-danger" role="group" aria-labelledby="delete-heading">
            <h3 id="delete-heading">Delete this profile?</h3>
            <p>
              This removes the selected encrypted profile and everything in it from this browser. It cannot be
              undone and cannot be recovered without an encrypted backup.
            </p>
            <p className="warning-banner">
              This is a delete action, not a security guarantee: anyone who can use this browser could erase
              local site data anyway, and browser data can sometimes be recovered from the device.
            </p>
            <div className="vault-actions">
              <button
                type="button"
                className="danger-solid"
                onClick={() => void removeSelected()}
                disabled={busy}
              >
                {action === 'delete' ? 'Deleting…' : 'Delete profile permanently'}
              </button>
              <button type="button" className="quiet" onClick={resetForms} disabled={busy}>
                Keep profile
              </button>
            </div>
          </div>
        )}

        {panel === 'create' && (
          <form
            className="vault-form"
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            <h2>Create a local profile</h2>
            <p className="muted">
              Only an icon and a passphrase are needed. Your passphrase stays in memory for this unlock and is
              never saved.
            </p>
            <fieldset className="vault-icon-field">
              <legend>Profile icon</legend>
              <div className="choice-grid">
                {ICONS.map((name) => (
                  <button
                    type="button"
                    key={name}
                    className={`choice vault-icon-choice ${icon === name ? 'selected' : ''}`}
                    aria-pressed={icon === name}
                    aria-label={`${name} icon`}
                    onClick={() => setIcon(name)}
                  >
                    <ProfileIcon icon={name} />
                  </button>
                ))}
              </div>
            </fieldset>
            <label className="field">
              Passphrase (at least 8 characters)
              <input
                type="password"
                value={passphrase}
                autoComplete="new-password"
                onChange={(event) => {
                  setPassphrase(event.target.value);
                  setError(null);
                }}
              />
            </label>
            <label className="field">
              Confirm passphrase
              <input
                type="password"
                value={confirm}
                autoComplete="new-password"
                onChange={(event) => {
                  setConfirm(event.target.value);
                  setError(null);
                }}
              />
            </label>
            <p className="field-hint">
              Use a phrase you can remember. There is no reset link and no server that can recover it.
            </p>
            <div className="vault-actions">
              <button type="submit" className="primary" disabled={busy}>
                {action === 'create' ? (
                  <>
                    <LoaderCircle size={18} className="spin" aria-hidden="true" /> Creating…
                  </>
                ) : (
                  'Create encrypted profile'
                )}
              </button>
              <button type="button" className="quiet" onClick={resetForms} disabled={busy}>
                Cancel
              </button>
            </div>
          </form>
        )}

        {panel === 'import' && (
          <form
            className="vault-form"
            onSubmit={(event) => {
              event.preventDefault();
              void restore();
            }}
          >
            <h2>Restore an encrypted backup</h2>
            <p className="muted">
              Restoring creates a new local profile. It never overwrites a profile already on this device.
            </p>
            <label className="field">
              Encrypted backup file
              <input
                ref={fileInput}
                type="file"
                accept=".json,application/json"
                onChange={(event) => void readBackup(event.target.files?.[0])}
              />
            </label>
            {backupName && (
              <p className="field-hint">
                Selected <strong>{backupName}</strong>. The file remains encrypted until it is restored.
              </p>
            )}
            <label className="field">
              Backup passphrase
              <input
                type="password"
                value={passphrase}
                autoComplete="current-password"
                onChange={(event) => {
                  setPassphrase(event.target.value);
                  setError(null);
                }}
              />
            </label>
            <div className="vault-actions">
              <button type="submit" className="primary" disabled={busy || !backupJson}>
                {action === 'import' ? (
                  <>
                    <LoaderCircle size={18} className="spin" aria-hidden="true" /> Restoring…
                  </>
                ) : (
                  'Restore profile'
                )}
              </button>
              <button type="button" className="quiet" onClick={resetForms} disabled={busy}>
                Cancel
              </button>
            </div>
          </form>
        )}

        {panel === null && (
          <div className="vault-actions vault-create-actions">
            <button type="button" className="secondary" onClick={() => startPanel('create')} disabled={busy}>
              <Notebook size={18} aria-hidden="true" /> Create local profile
            </button>
          </div>
        )}
      </section>

      <section className="vault-guest" aria-labelledby="guest-heading">
        <div>
          <h2 id="guest-heading">
            <UserRoundX size={18} aria-hidden="true" /> Or try a guest desk
          </h2>
          <p className="muted">
            Just looking? Guest mode does not save. Your work disappears when you close or reload this tab.
          </p>
        </div>
        <button type="button" className="quiet" onClick={onGuest} disabled={busy}>
          Continue as guest
        </button>
      </section>

      <p className="privacy-line">
        <ShieldCheck size={16} aria-hidden="true" /> Encryption happens in this browser. Passphrases and study
        data are never sent to a server.
      </p>
    </main>
  );
}
