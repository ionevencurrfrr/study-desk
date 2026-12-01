import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { StudyData } from '../types';
import { createStudyData } from '../data';
import { clearAllVaults, createVault, exportVault, listVaults } from '../storage';
import { VaultGate } from './VaultGate';

beforeEach(async () => {
  await clearAllVaults();
});

afterEach(() => {
  cleanup();
});

function makeData(marker = 'PRIVATE-LECTURE-MARKER'): StudyData {
  const data = createStudyData();
  data.profile.onboarded = true;
  data.subjects = [{ id: 'sub-bio', name: 'Biology', color: '#315be8' }];
  data.documents = [
    {
      id: 'doc-cells',
      name: 'Cells.pdf',
      kind: 'pdf',
      subjectId: 'sub-bio',
      pages: [
        {
          id: 'page-1',
          documentId: 'doc-cells',
          number: 1,
          label: 'p. 1',
          text: `Cell membrane ${marker}`,
          confidence: 0.95,
        },
      ],
      createdAt: 1_700_000_000_000,
      warnings: [],
    },
  ];
  return data;
}

describe('VaultGate', () => {
  it('shows no private study content before unlock, then opens the real vault', async () => {
    const data = makeData();
    const { id } = await createVault('a quiet correct passphrase', data, 'book');
    const onOpen = vi.fn();
    const onGuest = vi.fn();
    const { container } = render(<VaultGate onOpen={onOpen} onGuest={onGuest} />);

    expect(await screen.findByRole('button', { name: /Local profile book/i })).toBeInTheDocument();
    expect(screen.queryByText(/PRIVATE-LECTURE-MARKER/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Cell membrane/)).not.toBeInTheDocument();
    expect(container.textContent).not.toContain('a quiet correct passphrase');

    // The only passphrase input present is the unlock field; enter a wrong one first.
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'the wrong passphrase' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unlock profile' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Incorrect password/i);
    expect(onOpen).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'a quiet correct passphrase' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Unlock profile' }));

    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
    const [openedId, key, openedData] = onOpen.mock.calls[0];
    expect(openedId).toBe(id);
    expect(key).toMatchObject({ type: 'secret', extractable: false, algorithm: { name: 'AES-GCM' } });
    expect(openedData.documents[0].pages[0].text).toContain('PRIVATE-LECTURE-MARKER');
    // The passphrase is cleared as soon as the key is handed over.
    expect(screen.getByLabelText('Password')).toHaveValue('');
  });

  it('creates a real encrypted profile with only an icon and a confirmed passphrase', async () => {
    const onOpen = vi.fn();
    const { container } = render(<VaultGate onOpen={onOpen} onGuest={vi.fn()} />);
    await screen.findByRole('heading', { name: 'Your study space' });

    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(screen.getByRole('heading', { name: 'Create account' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/real name|date of birth|birthday|school name|email/i)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Password \(at least 8 characters\)/), {
      target: { value: 'short' },
    });
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/at least 8 characters/i);
    expect(await listVaults()).toHaveLength(0);

    fireEvent.change(screen.getByLabelText(/Password \(at least 8 characters\)/), {
      target: { value: 'a memorable local passphrase' },
    });
    fireEvent.change(screen.getByLabelText('Confirm password'), {
      target: { value: 'a memorable local passphrase' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'leaf icon' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));

    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
    const [, key, data] = onOpen.mock.calls[0];
    expect(key).toMatchObject({ type: 'secret', algorithm: { name: 'AES-GCM' } });
    expect(data.schemaVersion).toBe(1);
    expect(data.profile.onboarded).toBe(false);
    expect(container.textContent).not.toContain('a memorable local passphrase');

    const vaults = await listVaults();
    expect(vaults).toHaveLength(1);
    expect(vaults[0].icon).toBe('leaf');
  });

  it('restores a real encrypted export without overwriting the source profile', async () => {
    const source = await createVault('backup passphrase', makeData('RESTORED-MARKER'), 'compass');
    const json = await exportVault(source.id);
    expect(json).not.toContain('RESTORED-MARKER');
    await clearAllVaults();

    const onOpen = vi.fn();
    render(<VaultGate onOpen={onOpen} onGuest={vi.fn()} />);
    await screen.findByRole('heading', { name: 'Your study space' });
    fireEvent.click(screen.getByRole('button', { name: 'Restore backup' }));

    const file = new File([json], 'study-desk-backup.json', { type: 'application/json' });
    fireEvent.change(screen.getByLabelText('Encrypted backup file'), { target: { files: [file] } });
    expect(await screen.findByText(/Selected/)).toHaveTextContent('study-desk-backup.json');
    fireEvent.change(screen.getByLabelText('Backup password'), {
      target: { value: 'backup passphrase' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Restore profile' }));

    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
    const [newId, key, data] = onOpen.mock.calls[0];
    expect(newId).not.toBe(source.id);
    expect(key.type).toBe('secret');
    expect(data.documents[0].pages[0].text).toContain('RESTORED-MARKER');
    expect(await listVaults()).toHaveLength(1);
    expect((await listVaults())[0].id).toBe(newId);
  });

  it('deletes only the selected profile after an explicit warning, and offers an ephemeral guest desk', async () => {
    const first = await createVault('first profile passphrase', makeData('FIRST'), 'notebook');
    const second = await createVault('second profile passphrase', makeData('SECOND'), 'book');
    const beforeDelete = await listVaults();
    const selectedId = beforeDelete[0].id;
    const otherId = selectedId === first.id ? second.id : first.id;

    const onGuest = vi.fn();
    render(<VaultGate onOpen={vi.fn()} onGuest={onGuest} />);
    const selectedIcon = beforeDelete[0].icon;
    await screen.findByRole('button', { name: new RegExp(`Local profile ${selectedIcon}`, 'i') });

    fireEvent.click(screen.getByRole('button', { name: 'Delete this profile' }));
    expect(screen.getByRole('heading', { name: 'Delete this profile?' })).toBeInTheDocument();
    expect(screen.getByText(/not a security guarantee/i)).toBeInTheDocument();
    // Deleting is not possible by accident: the profile remains until the final action.
    expect(await listVaults()).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Delete profile permanently' }));
    await waitFor(async () => expect(await listVaults()).toHaveLength(1));
    expect((await listVaults())[0].id).toBe(otherId);

    fireEvent.click(screen.getByRole('button', { name: 'Continue as guest' }));
    expect(onGuest).toHaveBeenCalledTimes(1);
  });
});

it('offers a study-first start and keeps detailed privacy information in a disclosure',async()=>{render(<VaultGate onOpen={vi.fn()} onGuest={vi.fn()}/>);expect(await screen.findByRole('button',{name:'Start studying'})).toBeInTheDocument();const summary=screen.getByText('How your progress is saved');expect(summary.closest('details')).not.toHaveAttribute('open');});

it('uses simple account and password wording while keeping local-saving clear',async()=>{render(<VaultGate onOpen={vi.fn()} onGuest={vi.fn()}/>);fireEvent.click(await screen.findByRole('button',{name:'Create account'}));expect(screen.getByLabelText('Password (at least 8 characters)',{exact:true})).toBeInTheDocument();expect(screen.getByLabelText('Confirm password',{exact:true})).toBeInTheDocument();expect(screen.getByRole('button',{name:'Create account'})).toBeInTheDocument();expect(screen.getByText('Your account and progress are saved on this device.')).toBeInTheDocument();});
