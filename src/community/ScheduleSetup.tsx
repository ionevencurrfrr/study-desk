import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode
} from 'react';
import { api } from './api';
import type { Viewer } from './api';
import { ocrImage } from '../import/ocr';
import { prepareScheduleImage } from './schedule-image';
import {
  buildSavePayload,
  parseScheduleText,
  type Lunch,
  type PersonalScheduleItem,
  type ScheduleSavePayload,
  type ScheduleSlot,
  type ScheduleSource
} from './schedule-extract';

type EditorMode = 'upload' | 'manual';

interface EditorState {
  mode: EditorMode;
  token: number;
}

export interface ScheduleSetupContextValue {
  item: PersonalScheduleItem | null;
  loading: boolean;
  error: string;
  skipping: boolean;
  openEditor: (mode: EditorMode) => void;
  closeEditor: () => void;
  skip: () => Promise<boolean>;
  refresh: () => void;
  save: (payload: ScheduleSavePayload) => Promise<PersonalScheduleItem>;
}

const ScheduleSetupContext = createContext<ScheduleSetupContextValue | null>(null);

/** Optional so a panel can still be rendered alone in older tests or embeds. */
export function useScheduleSetup(): ScheduleSetupContextValue | null {
  return useContext(ScheduleSetupContext);
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function ScheduleSetupProvider({ user, children }: { user: Viewer; children: ReactNode }) {
  const [item, setItem] = useState<PersonalScheduleItem | null>(null);
  const [loading, setLoading] = useState(user.role === 'student');
  const [error, setError] = useState('');
  const [skipping, setSkipping] = useState(false);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [reload, setReload] = useState(0);
  const epoch = useRef(0);
  const token = useRef(0);

  useEffect(() => {
    const generation = ++epoch.current;
    setEditor(null);
    setItem(null);
    setError('');
    setSkipping(false);
    if (user.role !== 'student') {
      setLoading(false);
      return undefined;
    }
    let alive = true;
    setLoading(true);
    api<{ item: PersonalScheduleItem }>('/me/schedule')
      .then((response) => {
        if (!alive || generation !== epoch.current) return;
        if (!response?.item) throw new Error('Your private class list is not available yet.');
        setItem(response.item);
      })
      .catch((failure: unknown) => {
        if (alive && generation === epoch.current) {
          setError(messageOf(failure, 'Your private class list could not be loaded.'));
        }
      })
      .finally(() => {
        if (alive && generation === epoch.current) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [user.id, user.role, reload]);

  const openEditor = useCallback((mode: EditorMode) => {
    token.current += 1;
    setError('');
    setEditor({ mode, token: token.current });
  }, []);

  const closeEditor = useCallback(() => setEditor(null), []);
  const refresh = useCallback(() => setReload((value) => value + 1), []);

  const skip = useCallback(async () => {
    const generation = epoch.current;
    setSkipping(true);
    setError('');
    try {
      const response = await api<{ item: PersonalScheduleItem }>('/me/schedule/skip', {}, 'POST');
      if (!response?.item) throw new Error('That could not be confirmed. Try again.');
      if (generation === epoch.current) setItem(response.item);
      return true;
    } catch (failure) {
      if (generation === epoch.current) {
        setError(messageOf(failure, 'Could not save “Do this later”. Try again.'));
      }
      return false;
    } finally {
      if (generation === epoch.current) setSkipping(false);
    }
  }, []);

  const save = useCallback(async (payload: ScheduleSavePayload) => {
    const generation = epoch.current;
    const response = await api<{ item: PersonalScheduleItem }>('/me/schedule', payload, 'PUT');
    if (!response?.item) throw new Error('Your classes could not be confirmed. Try again.');
    if (generation === epoch.current) {
      setItem(response.item);
      setError('');
    }
    return response.item;
  }, []);

  return (
    <ScheduleSetupContext.Provider
      value={{ item, loading, error, skipping, openEditor, closeEditor, skip, refresh, save }}
    >
      {children}
      {editor && user.role === 'student' ? (
        <ScheduleEditor
          key={`${user.id}:${editor.token}`}
          mode={editor.mode}
          item={item}
          onClose={closeEditor}
          onSave={save}
        />
      ) : null}
    </ScheduleSetupContext.Provider>
  );
}

/** First-login prompt: optional, in the page flow, never a modal. */
export function ScheduleSetupCard() {
  const setup = useScheduleSetup();
  if (!setup || setup.loading || setup.item?.status !== 'new') return null;
  return (
    <section className="community-card schedule-setup-card" aria-labelledby="schedule-setup-title">
      <p className="community-eyebrow">OPTIONAL · PRIVATE TO YOU</p>
      <h2 id="schedule-setup-title">Add your schedule</h2>
      <p>
        Upload a screenshot or type your classes. You can also do this later.
      </p>
      <p className="community-muted">
        Your confirmed class list stays private. It is not connected to the school’s official rotation timing
        and does not join classrooms.
      </p>
      <div className="community-actions">
        <button className="primary" type="button" onClick={() => setup.openEditor('upload')}>
          Upload screenshot
        </button>
        <button className="primary" type="button" onClick={() => setup.openEditor('manual')}>
          Enter classes manually
        </button>
        <button
          className="quiet"
          type="button"
          disabled={setup.skipping}
          onClick={() => { void setup.skip(); }}
        >
          {setup.skipping ? 'Saving…' : 'Do this later'}
        </button>
      </div>
      {setup.error ? <p className="community-error" role="alert">{setup.error}</p> : null}
    </section>
  );
}

const PERIODS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
type Period = (typeof PERIODS)[number];
interface DraftRow {
  title: string;
  teacher: string;
  room: string;
}
type DraftRows = Record<Period, DraftRow>;

function blankRows(): DraftRows {
  return Object.fromEntries(PERIODS.map((period) => [period, { title: '', teacher: '', room: '' }])) as DraftRows;
}

function rowsFromSlots(slots: readonly ScheduleSlot[]): DraftRows {
  const rows = blankRows();
  for (const slot of slots) {
    if (slot.period < 1 || slot.period > 8) continue;
    rows[slot.period as Period] = {
      title: slot.title,
      teacher: slot.teacher ?? '',
      room: slot.room ?? ''
    };
  }
  return rows;
}

function hasAnyText(row: DraftRow): boolean {
  return Boolean(row.title.trim() || row.teacher.trim() || row.room.trim());
}

function clearCanvas(canvas: HTMLCanvasElement | null) {
  if (!canvas) return;
  try {
    const context = canvas.getContext('2d');
    context?.clearRect(0, 0, canvas.width, canvas.height);
  } finally {
    canvas.width = 1;
    canvas.height = 1;
  }
}

function ScheduleEditor({
  mode: initialMode,
  item,
  onClose,
  onSave
}: {
  mode: EditorMode;
  item: PersonalScheduleItem | null;
  onClose: () => void;
  onSave: (payload: ScheduleSavePayload) => Promise<PersonalScheduleItem>;
}) {
  const [mode, setMode] = useState<EditorMode>(initialMode);
  const [rows, setRows] = useState<DraftRows>(() => (
    initialMode === 'manual' && item?.status === 'saved' ? rowsFromSlots(item.slots) : blankRows()
  ));
  const [lunch, setLunch] = useState<Lunch>(initialMode === 'manual' && item?.status === 'saved' ? item.lunch : 'unknown');
  const [source, setSource] = useState<ScheduleSource>(() => {
    if (initialMode === 'upload') return 'screenshot';
    if (item?.status === 'saved' && item.source) return item.source;
    return 'manual';
  });
  const [noClasses, setNoClasses] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [ocrState, setOcrState] = useState<'idle' | 'preparing' | 'reading' | 'done' | 'error'>('idle');
  const [progress, setProgress] = useState(0);
  const [statusText, setStatusText] = useState('');
  const [ocrError, setOcrError] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<PersonalScheduleItem | null>(null);

  const mounted = useRef(true);
  const run = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const previewRef = useRef<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  const releaseImage = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    clearCanvas(canvasRef.current);
    canvasRef.current = null;
    if (previewRef.current) {
      URL.revokeObjectURL(previewRef.current);
      previewRef.current = null;
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    headingRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      mounted.current = false;
      run.current += 1;
      releaseImage();
      document.body.style.overflow = previousOverflow;
    };
  }, [releaseImage]);

  const invalidate = () => {
    setConfirmed(false);
    setSaveError('');
  };

  function close() {
    run.current += 1;
    releaseImage();
    setPreviewUrl(null);
    onClose();
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving && !saved) close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  async function chooseFile(file: File | undefined) {
    if (!file) return;
    const thisRun = ++run.current;
    abortRef.current?.abort();
    abortRef.current = null;
    releaseImage();
    setPreviewUrl(null);
    setRows(blankRows());
    setLunch('unknown');
    setNoClasses(false);
    setWarnings([]);
    setOcrError('');
    setSaveError('');
    setConfirmed(false);
    setSource('screenshot');
    setMode('upload');
    setOcrState('preparing');
    setProgress(0);
    setStatusText('Checking the image locally');

    let canvas: HTMLCanvasElement | null = null;
    try {
      const prepared = await prepareScheduleImage(file);
      if (!mounted.current || thisRun !== run.current) {
        clearCanvas(prepared.canvas);
        return;
      }
      canvas = prepared.canvas;
      canvasRef.current = prepared.canvas;
      const objectUrl = URL.createObjectURL(file);
      previewRef.current = objectUrl;
      setPreviewUrl(objectUrl);

      const controller = new AbortController();
      abortRef.current = controller;
      setOcrState('reading');
      const result = await ocrImage(
        prepared.canvas,
        (status, fraction) => {
          if (!mounted.current || thisRun !== run.current) return;
          setStatusText(status);
          setProgress(Math.max(0, Math.min(1, fraction)));
        },
        controller.signal
      );
      if (!mounted.current || thisRun !== run.current) return;
      abortRef.current = null;
      clearCanvas(canvas);
      canvasRef.current = null;
      canvas = null;
      setProgress(1);

      if (!result.text.trim()) {
        setOcrState('error');
        setOcrError('No readable text was found in this screenshot. Nothing was added. Try a clearer image or enter classes manually.');
        setWarnings(result.warnings);
        return;
      }
      const parsed = parseScheduleText(result.text);
      setRows(rowsFromSlots(parsed.slots));
      setLunch(parsed.lunch);
      setWarnings([...new Set([...result.warnings, ...parsed.warnings])]
        .map((warning) => warning.replace(/before studying/gi, 'before saving')));
      setOcrState('done');
      if (parsed.slots.length > 0) setSource('screenshot');
    } catch (failure) {
      if (!mounted.current || thisRun !== run.current) return;
      if (failure instanceof Error && (failure as Error & { code?: string }).code === 'cancelled') return;
      setOcrState('error');
      setOcrError(
        failure instanceof Error && /^(Choose|That|This|Those|Use )/.test(failure.message)
          ? failure.message
          : 'We could not read the screenshot text. Nothing was added. Try a clearer image or enter classes manually.'
      );
    } finally {
      clearCanvas(canvas);
      if (canvasRef.current === canvas) canvasRef.current = null;
    }
  }

  function update(period: Period, field: keyof DraftRow, value: string) {
    setRows((current) => ({ ...current, [period]: { ...current[period], [field]: value } }));
    invalidate();
  }

  function switchToManual() {
    setMode('manual');
    setOcrError('');
    if (!Object.values(rows).some(hasAnyText)) setSource('manual');
    invalidate();
  }

  function switchToUpload() {
    setMode('upload');
    invalidate();
  }

  function toggleNoClasses(checked: boolean) {
    setNoClasses(checked);
    if (checked) setRows(blankRows());
    setConfirmed(false);
    setSaveError('');
  }

  async function submit() {
    setSaveError('');
    if (!confirmed) {
      setSaveError('Review the fields and confirm them before saving.');
      return;
    }
    const filled = PERIODS
      .map((period) => ({ period, ...rows[period] }))
      .filter((row) => !noClasses && hasAnyText(row));
    if (!noClasses) {
      const missingTitle = filled.find((row) => !row.title.trim());
      if (missingTitle) {
        setSaveError(`Period ${missingTitle.period} has a teacher or room but needs a course title.`);
        return;
      }
      if (filled.length === 0) {
        setSaveError('Add at least one class, or confirm that you have no current classes.');
        return;
      }
    }

    let payload: ScheduleSavePayload;
    try {
      payload = buildSavePayload(
        filled.map((row) => ({
          period: row.period,
          title: row.title,
          ...(row.teacher.trim() ? { teacher: row.teacher.trim() } : {}),
          ...(row.room.trim() ? { room: row.room.trim() } : {})
        })),
        lunch,
        source
      );
    } catch (failure) {
      setSaveError(messageOf(failure, 'Check the class fields and try again.'));
      return;
    }

    setSaving(true);
    try {
      const result = await onSave(payload);
      if (!mounted.current) return;
      setSaved(result);
      releaseImage();
      setPreviewUrl(null);
    } catch (failure) {
      if (mounted.current) {
        const message = messageOf(failure, 'Your classes could not be saved. Try again.');
        setSaveError(
          noClasses && /slots must contain 1 to 8 rows/i.test(message)
            ? 'This server still requires at least one class row, so the no-current-class claim could not be saved. Nothing was changed. Add a class or use Do this later.'
            : message
        );
      }
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

  if (saved) {
    return (
      <div className="community-dialog-backdrop">
        <section
          role="dialog"
          aria-modal="true"
          aria-labelledby="schedule-saved-title"
          className="community-dialog schedule-setup-dialog"
        >
          <p className="community-eyebrow">PRIVATE TO YOU</p>
          <h2 id="schedule-saved-title">Classes saved</h2>
          <p role="status">
            Your class list is saved privately to your account. These are personal classes, not connected
            to official rotation timing, bells, rooms or attendance.
          </p>
          <p className="community-muted">You can change or re-upload them anytime from Now &amp; next.</p>
          <div className="community-actions">
            <button className="primary" type="button" autoFocus onClick={onClose}>Done</button>
          </div>
        </section>
      </div>
    );
  }

  const hasRows = Object.values(rows).some(hasAnyText);
  const confirmLabel = mode === 'upload'
    ? 'I checked these classes against my screenshot.'
    : 'I checked these classes are correct.';

  return (
    <div
      className="community-dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) close();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="schedule-editor-title"
        className="community-dialog schedule-setup-dialog"
      >
        <div className="community-row schedule-setup-dialog-head">
          <div>
            <p className="community-eyebrow">OPTIONAL · PRIVATE TO YOU</p>
            <h2 id="schedule-editor-title" ref={headingRef} tabIndex={-1}>Your classes</h2>
          </div>
          <button className="quiet" type="button" onClick={close} disabled={saving}>Cancel</button>
        </div>

        <p className="community-muted">
          Enter your classes below. Leave unused periods blank. Live letter-day and class timing are not connected yet.
          {item?.status === 'saved' ? ' Saving replaces your current saved list; cancel leaves it unchanged.' : ''}
        </p>

        <div className="community-actions schedule-setup-source" role="group" aria-label="How to add classes">
          <button
            className={mode === 'upload' ? 'secondary' : 'quiet'}
            type="button"
            aria-pressed={mode === 'upload'}
            onClick={switchToUpload}
          >
            Upload screenshot
          </button>
          <button
            className={mode === 'manual' ? 'secondary' : 'quiet'}
            type="button"
            aria-pressed={mode === 'manual'}
            onClick={switchToManual}
          >
            Enter manually
          </button>
        </div>

        {mode === 'upload' ? (
          <div className="schedule-setup-upload">
            <label className="schedule-setup-file" htmlFor="schedule-screenshot">
              Choose a schedule screenshot (JPEG, PNG or WebP)
              <input
                id="schedule-screenshot"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  void chooseFile(file);
                }}
              />
            </label>
            <p className="community-muted">
              Up to 10 MB, 24 megapixels and 8000px per side. Text recognition runs locally with
              Tesseract OCR; the screenshot and recognized text stay in this browser tab. They are never
              uploaded or saved.
            </p>
            {previewUrl ? (
              <figure className="schedule-setup-preview">
                <img src={previewUrl} alt="Preview of the selected schedule screenshot" />
                <figcaption className="community-muted">
                  Check the image against the fields below. The image is cleared when you cancel, save or
                  close this window.
                </figcaption>
              </figure>
            ) : null}
            {ocrState === 'preparing' || ocrState === 'reading' ? (
              <p className="community-muted" role="status">
                {ocrState === 'preparing' ? 'Preparing the screenshot locally…' : `Reading text locally… ${Math.round(progress * 100)}%`}
                {ocrState === 'reading' && statusText && !/recognizing text/i.test(statusText) ? ` (${statusText})` : ''}
              </p>
            ) : null}
            {ocrError ? (
              <div className="community-error" role="alert">
                <p>{ocrError}</p>
                <button className="secondary" type="button" onClick={switchToManual}>
                  Enter classes manually instead
                </button>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="community-muted">
            Type what you know. Leave any period blank if you do not have a class then. You can also
            upload a screenshot instead.
          </p>
        )}

        {warnings.length > 0 ? (
          <div className="schedule-setup-warning" role="note">
            <strong>Check these fields against your source.</strong>
            <ul>
              {warnings.map((warning) => <li key={warning}>{warning}</li>)}
            </ul>
          </div>
        ) : null}

        <div className="schedule-setup-rows">
          {PERIODS.map((period) => (
            <fieldset key={period} className="schedule-setup-row" disabled={noClasses}>
              <legend>Period {period}</legend>
              <label htmlFor={`schedule-period-${period}-title`}>Period {period} course title</label>
              <input
                id={`schedule-period-${period}-title`}
                value={rows[period].title}
                maxLength={120}
                autoComplete="off"
                onChange={(event) => update(period, 'title', event.target.value)}
              />
              <div className="schedule-setup-row-fields">
                <div>
                  <label htmlFor={`schedule-period-${period}-teacher`}>Period {period} teacher (optional)</label>
                  <input
                    id={`schedule-period-${period}-teacher`}
                    value={rows[period].teacher}
                    maxLength={80}
                    autoComplete="off"
                    onChange={(event) => update(period, 'teacher', event.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor={`schedule-period-${period}-room`}>Period {period} room (optional)</label>
                  <input
                    id={`schedule-period-${period}-room`}
                    value={rows[period].room}
                    maxLength={40}
                    autoComplete="off"
                    onChange={(event) => update(period, 'room', event.target.value)}
                  />
                </div>
              </div>
            </fieldset>
          ))}
        </div>

        <label htmlFor="schedule-lunch">Lunch period</label>
        <select
          id="schedule-lunch"
          value={lunch}
          onChange={(event) => {
            setLunch(event.target.value as Lunch);
            invalidate();
          }}
        >
          <option value="unknown">Not sure / not listed</option>
          <option value="first">First lunch</option>
          <option value="second">Second lunch</option>
        </select>

        <label className="community-check">
          <input
            type="checkbox"
            checked={noClasses}
            onChange={(event) => toggleNoClasses(event.target.checked)}
          />
          I have no current classes to list.
        </label>

        <label className="community-check">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => {
              setConfirmed(event.target.checked);
              setSaveError('');
            }}
          />
          {confirmLabel}
        </label>

        {saveError ? <p className="community-error" role="alert">{saveError}</p> : null}
        {!hasRows && !noClasses ? (
          <p className="community-muted">No classes entered yet. Add a title, or use the no-current-classes option.</p>
        ) : null}

        <p className="community-muted">
          Only the fields above are sent when you confirm. The screenshot, its preview and any
          recognized text are never included.
        </p>

        <div className="community-actions">
          <button className="primary" type="button" disabled={!confirmed || saving} onClick={() => { void submit(); }}>
            {saving ? 'Saving…' : 'Save my classes'}
          </button>
          <button className="secondary" type="button" onClick={close} disabled={saving}>Cancel without saving</button>
        </div>
      </section>
    </div>
  );
}
