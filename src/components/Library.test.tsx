import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { StudyData } from '../types';
import { createStudyData } from '../data';
import { Library } from './Library';

afterEach(() => {
  cleanup();
});

function baseData(): StudyData {
  const data = createStudyData();
  data.subjects = [{ id: 'sub-bio', name: 'Biology', color: '#315be8' }];
  return data;
}

function props(data: StudyData) {
  return {
    data,
    onAdd: vi.fn(),
    onDelete: vi.fn(),
    onSelect: vi.fn(),
    onSubjectAdd: vi.fn(),
  };
}

describe('Library intake', () => {
  it('extracts real pasted text, reviews and edits the page, then adds it with a created General subject', () => {
    const p = props(createStudyData());
    render(<Library {...p} />);
    expect(screen.getByRole('heading', { name: 'Nothing on the desk yet' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/paste notes/i), {
      target: {
        value: 'Photosynthesis converts light energy into chemical energy. Chlorophyll absorbs light.',
      },
    });
    expect(screen.getByRole('button', { name: 'Add pasted text' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Add pasted text' }));

    expect(screen.getByRole('heading', { name: 'Check your text' })).toBeInTheDocument();
    expect(screen.getByRole('heading', {name:'Check your text'}).closest('.review-heading')?.querySelector('.library-count')).toHaveTextContent('10 words');
    const page = screen.getByLabelText(/Pasted text text$/) as HTMLTextAreaElement;
    expect(page.value).toContain('Photosynthesis converts light energy');

    fireEvent.change(page, {
      target: {
        value:
          'Photosynthesis converts light energy into chemical energy. Chlorophyll absorbs light. EDITED-SOURCE-MARKER',
      },
    });
    expect(screen.getByRole('heading', {name:'Check your text'}).closest('.review-heading')?.querySelector('.library-count')).toHaveTextContent('11 words');

    fireEvent.click(screen.getByRole('button', { name: 'Add to study desk' }));

    expect(p.onSubjectAdd).toHaveBeenCalledWith('General');
    expect(p.onAdd).toHaveBeenCalledTimes(1);
    const [files, subjectId] = p.onAdd.mock.calls[0];
    expect(subjectId).toBe('general');
    expect(files).toHaveLength(1);
    expect(files[0].name).toBe('Pasted notes');
    expect(files[0].kind).toBe('text');
    expect(files[0].pages[0].text).toContain('EDITED-SOURCE-MARKER');
    expect(screen.queryByRole('heading', { name: 'Check your text' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/added to General/i);
  });

  it('uses the real file pipeline for a text upload and the selected subject', async () => {
    const p = props(baseData());
    render(<Library {...p} />);
    const input = screen.getByLabelText('Add study material files');
    fireEvent.change(input, {
      target: { files: [new File(['Alpha beta gamma delta.'], 'notes.txt', { type: 'text/plain' })] },
    });

    expect(await screen.findByRole('heading', { name: 'Check your text' })).toBeInTheDocument();
    expect(screen.getByLabelText('Material name')).toHaveValue('notes.txt');
    expect(screen.getByRole('heading', {name:'Check your text'}).closest('.review-heading')?.querySelector('.library-count')).toHaveTextContent('4 words');
    expect(screen.getByText('TEXT')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add to study desk' }));
    expect(p.onSubjectAdd).not.toHaveBeenCalled();
    const [files, subjectId] = p.onAdd.mock.calls[0];
    expect(subjectId).toBe('sub-bio');
    expect(files[0].pages[0].text).toBe('Alpha beta gamma delta.');
  });

  it('shows only source-derived counts for saved materials and opens one on selection', () => {
    const data = baseData();
    data.documents = [
      {
        id: 'doc-cells',
        name: 'Cells.docx',
        kind: 'docx',
        subjectId: 'sub-bio',
        pages: [
          {
            id: 'pg-1',
            documentId: 'doc-cells',
            number: 1,
            label: 'Section 1',
            text: 'one two three four',
          },
        ],
        createdAt: 1_700_000_000_000,
        warnings: [],
      },
    ];
    const p = props(data);
    render(<Library {...p} />);

    const open = screen.getByRole('button', { name: 'Open Cells.docx' });
    expect(open).toHaveTextContent('Biology');
    expect(open).toHaveTextContent('1 page');
    expect(open).toHaveTextContent('4 words');
    expect(screen.getByText(/These word counts come from your files/)).toBeInTheDocument();
    fireEvent.click(open);
    expect(p.onSelect).toHaveBeenCalledWith('doc-cells');
  });

  it('rejects legacy and unsupported files with an explicit error and never calls extraction', () => {
    const p = props(baseData());
    const { container } = render(<Library {...p} />);
    fireEvent.change(screen.getByLabelText('Add study material files'), {
      target: { files: [new File(['legacy'], 'old-notes.doc')] },
    });

    expect(screen.getByRole('alert')).toHaveTextContent(/old Word \.doc files cannot be read here/i);
    expect(screen.getByRole('alert')).toHaveTextContent(/Save it as \.docx or PDF/i);
    expect(screen.queryByRole('heading', { name: 'Check your text' })).not.toBeInTheDocument();
    expect(container.querySelector('.extraction-progress')).not.toBeInTheDocument();
  });

  it('deletes a saved material only after an inline confirmation', () => {
    const data = baseData();
    data.documents = [
      {
        id: 'doc-1',
        name: 'Cells.pdf',
        kind: 'pdf',
        subjectId: 'sub-bio',
        pages: [{ id: 'p1', documentId: 'doc-1', number: 1, label: 'p. 1', text: 'cell membrane' }],
        createdAt: 1_700_000_000_000,
        warnings: [],
      },
    ];
    const p = props(data);
    render(<Library {...p} />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Cells.pdf' }));
    expect(p.onDelete).not.toHaveBeenCalled();
    expect(screen.getByRole('group', { name: 'Delete Cells.pdf?' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Delete$/ }));
    expect(p.onDelete).toHaveBeenCalledWith('doc-1');
  });

  it('renders extracted text as values, never as injected HTML', async () => {
    const p = props(baseData());
    const { container } = render(<Library {...p} />);
    fireEvent.change(screen.getByLabelText(/paste notes/i), {
      target: { value: '<img src=x onerror="window.__xss=1"> readable source words here' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add pasted text' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Check your text' })).toBeInTheDocument());
    expect(container.querySelector('img[src="x"]')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Pasted text text$/)).toHaveValue(
      '<img src=x onerror="window.__xss=1"> readable source words here',
    );
  });
});
