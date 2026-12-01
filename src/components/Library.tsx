import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ClipboardPaste,
  FileText,
  FileUp,
  LoaderCircle,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { ExtractedFile, StudyData } from '../types';
import { ExtractionError, extractFiles, extractPastedText } from '../import';

export interface LibraryProps {
  data: StudyData;
  onAdd: (files: ExtractedFile[], subjectId: string) => void;
  onDelete: (id: string) => void;
  onSelect: (id: string) => void;
  onSubjectAdd: (name: string) => void;
}

/** A parent that creates the fallback subject should use this id for the first add. */
export const GENERAL_SUBJECT_ID = 'general';

const SUPPORTED_EXTENSIONS = new Set([
  'pdf',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'bmp',
  'avif',
  'docx',
  'pptx',
  'txt',
  'md',
  'markdown',
  'csv',
  'tsv',
  'json',
  'log',
]);

const SUPPORTED_MIME = /^(application\/pdf|image\/(png|jpeg|webp|gif|bmp|avif)|text\/plain|application\/vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|presentationml\.presentation))$/;
const LEGACY_EXTENSIONS = new Set(['doc', 'docm', 'ppt', 'pptm']);
const ACCEPT =
  '.pdf,.png,.jpg,.jpeg,.webp,.gif,.bmp,.avif,.docx,.pptx,.txt,.md,.markdown,.csv,.tsv,.json,.log';

function extensionOf(name: string): string {
  const match = /\.([^.\\/]+)$/.exec(name);
  return match ? match[1].toLowerCase() : '';
}

function unsupportedMessage(file: File): string | null {
  const ext = extensionOf(file.name);
  if (LEGACY_EXTENSIONS.has(ext)) {
    return `${file.name}: legacy ${ext.startsWith('doc') ? 'Word .doc' : 'PowerPoint .ppt'} files cannot be read here. Export it as ${ext.startsWith('doc') ? '.docx' : '.pptx'} or PDF, then add it again.`;
  }
  if (SUPPORTED_EXTENSIONS.has(ext) || SUPPORTED_MIME.test(file.type)) return null;
  return `${file.name}: unsupported file type. Add a PDF, PNG/JPG image, DOCX, PPTX or plain-text file.`;
}

function wordCount(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function fileWords(file: ExtractedFile): number {
  return file.pages.reduce((total, page) => total + wordCount(page.text), 0);
}

function cloneExtracted(file: ExtractedFile): ExtractedFile {
  return {
    ...file,
    pages: file.pages.map((page) => ({ ...page })),
    warnings: [...file.warnings],
  };
}

function formatDate(timestamp: number): string {
  if (!timestamp) return 'date unknown';
  return new Date(timestamp).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

/**
 * Add-and-review workspace for local study material. Extraction always runs through the
 * import pipeline in this tab; nothing here invents a summary, score or page count.
 */
export function Library({ data, onAdd, onDelete, onSelect, onSubjectAdd }: LibraryProps) {
  const [stage, setStage] = useState<'idle' | 'extracting' | 'review'>('idle');
  const [reviewFiles, setReviewFiles] = useState<ExtractedFile[]>([]);
  const [progress, setProgress] = useState<{ file: string; stage: string; fraction: number } | null>(null);
  const [pasteText, setPasteText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [subjectId, setSubjectId] = useState('');
  const [addingSubject, setAddingSubject] = useState(false);
  const [subjectName, setSubjectName] = useState('');
  const [pendingSubject, setPendingSubject] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      abortRef.current?.abort();
    };
  }, []);

  // Pick up a subject the parent has just created (ids are owned by the parent).
  useEffect(() => {
    if (data.subjects.length === 0) {
      if (subjectId !== '') setSubjectId('');
      return;
    }
    const current = data.subjects.find((subject) => subject.id === subjectId);
    if (current) {
      setPendingSubject(null);
      return;
    }
    const wanted = pendingSubject
      ? data.subjects.find((subject) => subject.name.toLowerCase() === pendingSubject.toLowerCase())
      : undefined;
    setSubjectId(wanted?.id ?? data.subjects[0].id);
    if (wanted) setPendingSubject(null);
  }, [data.subjects, pendingSubject, subjectId]);

  const targetSubjectId = useMemo(() => {
    if (data.subjects.length === 0) return GENERAL_SUBJECT_ID;
    return data.subjects.some((subject) => subject.id === subjectId)
      ? subjectId
      : data.subjects[0].id;
  }, [data.subjects, subjectId]);

  const subjectNameFor = (id: string): string =>
    data.subjects.find((subject) => subject.id === id)?.name ?? (id === GENERAL_SUBJECT_ID ? 'General' : 'Unfiled');

  const canAdd =
    reviewFiles.length > 0 &&
    reviewFiles.every(
      (file) => file.pages.length > 0 && file.pages.every((page) => page.text.trim().length > 0),
    );

  function beginJob() {
    setError(null);
    setNotice(null);
    setDeleteId(null);
  }

  async function handleFiles(list: FileList | File[] | null) {
    const incoming = list ? Array.from(list) : [];
    beginJob();
    setReviewFiles([]);
    if (incoming.length === 0) return;

    const supported: File[] = [];
    const problems: string[] = [];
    for (const file of incoming) {
      const problem = unsupportedMessage(file);
      if (problem) problems.push(problem);
      else supported.push(file);
    }
    if (problems.length) setError(problems.join(' '));
    if (supported.length === 0) {
      setStage('idle');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setStage('extracting');
    setProgress({ file: supported[0].name, stage: 'Preparing local extraction', fraction: 0 });
    try {
      const extracted = await extractFiles(
        supported,
        (update) => {
          if (mounted.current && !controller.signal.aborted) setProgress(update);
        },
        controller.signal,
      );
      if (!mounted.current) return;
      if (extracted.length === 0) {
        setStage('idle');
        setError('No readable material was found in those files.');
        return;
      }
      setReviewFiles(extracted.map(cloneExtracted));
      setStage('review');
    } catch (extractError) {
      if (!mounted.current) return;
      setStage('idle');
      if (controller.signal.aborted || (extractError instanceof ExtractionError && extractError.code === 'cancelled')) {
        setNotice('Extraction cancelled. Nothing was added.');
      } else if (extractError instanceof ExtractionError) {
        setError(extractError.message);
      } else {
        setError(extractError instanceof Error ? extractError.message : 'Extraction failed.');
      }
    } finally {
      if (mounted.current && abortRef.current === controller) {
        abortRef.current = null;
        setProgress(null);
      }
    }
  }

  function handlePaste() {
    beginJob();
    if (!pasteText.trim()) {
      setError('Paste some text first.');
      return;
    }
    try {
      const extracted = extractPastedText(pasteText, 'Pasted notes');
      setReviewFiles([cloneExtracted(extracted)]);
      setPasteText('');
      setStage('review');
    } catch (pasteError) {
      setStage('idle');
      setError(
        pasteError instanceof Error
          ? pasteError.message
          : 'That pasted text could not be prepared.',
      );
    }
  }

  function cancelExtraction() {
    abortRef.current?.abort();
    abortRef.current = null;
    setProgress(null);
    setStage('idle');
    setNotice('Extraction cancelled. Nothing was added.');
  }

  function updateReviewName(index: number, name: string) {
    setReviewFiles((files) => files.map((file, i) => (i === index ? { ...file, name } : file)));
  }

  function updateReviewPage(index: number, pageIndex: number, text: string) {
    setReviewFiles((files) =>
      files.map((file, i) =>
        i === index
          ? {
              ...file,
              pages: file.pages.map((page, p) => (p === pageIndex ? { ...page, text } : page)),
            }
          : file,
      ),
    );
  }

  function removeReviewFile(index: number) {
    setReviewFiles((files) => {
      const next = files.filter((_, i) => i !== index);
      if (next.length === 0) setStage('idle');
      return next;
    });
  }

  function addToDesk() {
    if (!canAdd) {
      setError('Every page needs some text before it can be added.');
      return;
    }
    const creatingGeneral = data.subjects.length === 0;
    if (creatingGeneral) onSubjectAdd('General');
    onAdd(
      reviewFiles.map((file) => ({
        ...cloneExtracted(file),
        name: file.name.trim() || 'Untitled material',
        pages: file.pages.map((page) => ({ ...page, text: page.text.trim() })),
      })),
      creatingGeneral ? GENERAL_SUBJECT_ID : targetSubjectId,
    );
    const count = reviewFiles.length;
    setReviewFiles([]);
    setStage('idle');
    setError(null);
    setNotice(
      `${count} ${count === 1 ? 'material' : 'materials'} added to ${
        creatingGeneral ? 'General' : subjectNameFor(targetSubjectId)
      }.`,
    );
  }

  function submitSubject() {
    const name = subjectName.trim();
    if (!name) {
      setError('Give the subject a name.');
      return;
    }
    if (data.subjects.some((subject) => subject.name.toLowerCase() === name.toLowerCase())) {
      setError(`"${name}" is already a subject.`);
      return;
    }
    onSubjectAdd(name);
    setPendingSubject(name);
    setAddingSubject(false);
    setSubjectName('');
    setError(null);
    setNotice(`Subject "${name}" added.`);
  }

  const materials = useMemo(
    () => [...data.documents].sort((a, b) => b.createdAt - a.createdAt),
    [data.documents],
  );

  return (
    <section className="library" aria-labelledby="library-heading">
      <header className="library-header">
        <div>
          <p className="eyebrow">Add and review</p>
          <h1 id="library-heading">Your study materials</h1>
          <p className="muted">
            Files are read on this device. You review the extracted pages before anything is saved to your
            profile.
          </p>
        </div>
        <span className="library-count">
          {materials.length} {materials.length === 1 ? 'material' : 'materials'}
        </span>
      </header>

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

      <section className="add-panel" aria-labelledby="add-heading" aria-busy={stage === 'extracting'}>
        <div className="add-panel-heading">
          <h2 id="add-heading">
            <FileUp size={20} aria-hidden="true" /> Add material
          </h2>
          <p className="muted">PDF, scanned image with OCR, DOCX, PPTX, or plain text.</p>
        </div>

        <div
          className={`drop-zone ${dragging ? 'dragging' : ''}`}
          onDragEnter={(event) => {
            event.preventDefault();
            if (stage !== 'extracting') setDragging(true);
          }}
          onDragOver={(event) => {
            event.preventDefault();
            if (stage !== 'extracting') setDragging(true);
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            if (stage === 'extracting') return;
            void handleFiles(event.dataTransfer.files);
          }}
        >
          <Upload size={28} aria-hidden="true" />
          <p>
            <strong>Drop files here</strong> or choose them from this device.
          </p>
          <label htmlFor="library-file-input" className="primary">
            Choose files
          </label>
          <input
            id="library-file-input"
            className="sr-only"
            type="file"
            multiple
            accept={ACCEPT}
            aria-label="Add study material files"
            disabled={stage === 'extracting'}
            onChange={(event) => {
              void handleFiles(event.target.files);
              event.target.value = '';
            }}
          />
          <p className="field-hint">
            Legacy .doc or .ppt? Export it as .docx or PDF first. Files are never uploaded to a server.
          </p>
        </div>

        {stage === 'extracting' && (
          <div className="extraction-status" role="status" aria-live="polite">
            <div className="extraction-status-text">
              <LoaderCircle size={18} className="spin" aria-hidden="true" />
              <span>
                {progress?.file ? `${progress.file} — ` : ''}
                {progress?.stage ?? 'Preparing local extraction'}
              </span>
              <strong>{Math.round((progress?.fraction ?? 0) * 100)}%</strong>
            </div>
            <progress
              className="extraction-progress"
              aria-label="Extraction progress"
              max={100}
              value={Math.round((progress?.fraction ?? 0) * 100)}
            />
            <button type="button" className="quiet" onClick={cancelExtraction}>
              Cancel extraction
            </button>
          </div>
        )}

        <div className="paste-panel">
          <label className="field">
            <span>
              <ClipboardPaste size={18} aria-hidden="true" /> Or paste notes
            </span>
            <textarea
              value={pasteText}
              rows={4}
              disabled={stage === 'extracting'}
              placeholder="Paste plain text from your notes, a document or a web page you can use."
              onChange={(event) => {
                setPasteText(event.target.value);
                if (error) setError(null);
              }}
            />
          </label>
          <button
            type="button"
            className="secondary"
            onClick={handlePaste}
            disabled={!pasteText.trim() || stage === 'extracting'}
          >
            Add pasted text
          </button>
        </div>
      </section>

      {stage === 'review' && (
        <section className="review-panel" aria-labelledby="review-heading">
          <div className="review-heading">
            <div>
              <p className="eyebrow">Step 2 of 2</p>
              <h2 id="review-heading">Review extracted text</h2>
              <p className="muted">
                Check each page before saving. OCR and layout conversion can be imperfect; edits stay local.
              </p>
            </div>
            <span className="library-count">
              {reviewFiles.reduce((total, file) => total + fileWords(file), 0).toLocaleString()} source words
            </span>
          </div>

          {reviewFiles.map((file, fileIndex) => (
            <article className="review-file" key={`${file.name}-${fileIndex}`}>
              <div className="review-file-heading">
                <label className="field">
                  Material name
                  <input
                    value={file.name}
                    maxLength={200}
                    onChange={(event) => updateReviewName(fileIndex, event.target.value)}
                  />
                </label>
                <div className="review-file-meta">
                  <span className="kind-badge">{file.kind.toUpperCase()}</span>
                  <span>
                    {file.pages.length} {file.pages.length === 1 ? 'page' : 'pages'} ·{' '}
                    {fileWords(file).toLocaleString()} words
                  </span>
                  <button
                    type="button"
                    className="quiet danger"
                    onClick={() => removeReviewFile(fileIndex)}
                    aria-label={`Remove ${file.name} from review`}
                  >
                    <X size={16} aria-hidden="true" /> Remove
                  </button>
                </div>
              </div>

              {file.warnings.length > 0 && (
                <div className="warning-banner" role="note">
                  <AlertTriangle size={18} aria-hidden="true" />
                  <ul>
                    {file.warnings.map((warning, i) => (
                      <li key={`${warning}-${i}`}>{warning}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="review-pages">
                {file.pages.map((page, pageIndex) => (
                  <label className="review-page" key={`${page.number}-${pageIndex}`}>
                    <span className="page-label">
                      <span>{page.label || `Page ${page.number}`}</span>
                      <span>
                        {wordCount(page.text).toLocaleString()} words
                        {typeof page.confidence === 'number' && page.confidence < 0.8
                          ? ` · OCR confidence ${Math.round(page.confidence * 100)}% — check this page`
                          : ''}
                      </span>
                    </span>
                    <textarea
                      value={page.text}
                      rows={Math.min(12, Math.max(4, Math.ceil(page.text.length / 90)))}
                      aria-label={`${file.name} — ${page.label || `page ${page.number}`} text`}
                      onChange={(event) => updateReviewPage(fileIndex, pageIndex, event.target.value)}
                    />
                  </label>
                ))}
              </div>
            </article>
          ))}

          <div className="review-actions">
            <div className="subject-picker">
              <label className="field">
                Subject
                <select
                  value={targetSubjectId}
                  onChange={(event) => setSubjectId(event.target.value)}
                >
                  {data.subjects.length === 0 ? (
                    <option value={GENERAL_SUBJECT_ID}>General (will be created)</option>
                  ) : (
                    data.subjects.map((subject) => (
                      <option value={subject.id} key={subject.id}>
                        {subject.name}
                      </option>
                    ))
                  )}
                </select>
              </label>
              {!addingSubject ? (
                <button type="button" className="quiet" onClick={() => setAddingSubject(true)}>
                  <Plus size={16} aria-hidden="true" /> New subject
                </button>
              ) : (
                <div className="inline-form">
                  <label className="field">
                    New subject name
                    <input
                      value={subjectName}
                      maxLength={80}
                      onChange={(event) => setSubjectName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          submitSubject();
                        }
                      }}
                    />
                  </label>
                  <button type="button" className="secondary" onClick={submitSubject}>
                    Add
                  </button>
                  <button
                    type="button"
                    className="quiet"
                    onClick={() => {
                      setAddingSubject(false);
                      setSubjectName('');
                    }}
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
            <div className="review-submit">
              <p className="field-hint">
                {reviewFiles.length} {reviewFiles.length === 1 ? 'file' : 'files'} ·{' '}
                {reviewFiles.reduce((total, file) => total + fileWords(file), 0).toLocaleString()} words
              </p>
              <button type="button" className="primary" onClick={addToDesk} disabled={!canAdd}>
                <Check size={18} aria-hidden="true" /> Add to study desk
              </button>
            </div>
          </div>
          {!canAdd && <p className="field-hint">Every page needs some text before it can be added.</p>}
        </section>
      )}

      <section className="materials-panel" aria-labelledby="materials-heading">
        <div className="materials-heading">
          <h2 id="materials-heading">Saved materials</h2>
          <p className="muted">Only source words are counted here — no estimates or invented summaries.</p>
        </div>

        {materials.length === 0 ? (
          <div className="empty-state">
            <FileText size={28} aria-hidden="true" />
            <h3>Nothing on the desk yet</h3>
            <p>Add a PDF, image, DOCX, PPTX or text file above. You can review every page first.</p>
          </div>
        ) : (
          <ul className="material-list">
            {materials.map((document) => {
              const words = document.pages.reduce((total, page) => total + wordCount(page.text), 0);
              return (
                <li className="material-row" key={document.id}>
                  <button
                    type="button"
                    className="material-open"
                    onClick={() => onSelect(document.id)}
                    aria-label={`Open ${document.name}`}
                  >
                    <span className="material-icon" aria-hidden="true">
                      <FileText size={20} />
                    </span>
                    <span className="material-meta">
                      <strong>{document.name}</strong>
                      <span>
                        {subjectNameFor(document.subjectId)} · {document.kind.toUpperCase()} ·{' '}
                        {document.pages.length} {document.pages.length === 1 ? 'page' : 'pages'} ·{' '}
                        {words.toLocaleString()} source words · added {formatDate(document.createdAt)}
                      </span>
                      {document.warnings.length > 0 && (
                        <span className="material-warning">
                          <AlertTriangle size={14} aria-hidden="true" /> {document.warnings.length}{' '}
                          {document.warnings.length === 1 ? 'review note' : 'review notes'}
                        </span>
                      )}
                    </span>
                  </button>
                  {deleteId === document.id ? (
                    <span className="material-confirm" role="group" aria-label={`Delete ${document.name}?`}>
                      <span>Delete this material?</span>
                      <button
                        type="button"
                        className="danger-solid"
                        onClick={() => {
                          onDelete(document.id);
                          setDeleteId(null);
                          setNotice(`"${document.name}" deleted.`);
                        }}
                      >
                        Delete
                      </button>
                      <button type="button" className="quiet" onClick={() => setDeleteId(null)}>
                        Keep
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="quiet danger icon-button"
                      aria-label={`Delete ${document.name}`}
                      onClick={() => setDeleteId(document.id)}
                    >
                      <Trash2 size={18} aria-hidden="true" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </section>
  );
}
