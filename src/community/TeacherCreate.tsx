import {useEffect, useState, type ChangeEvent} from 'react';
import {Upload, FileText, Layers, HelpCircle, BookOpenCheck, Sparkles} from 'lucide-react';
import {api} from './api';
import {extractFiles} from '../import';
import type {ScreenProps, Classroom} from './types';
import {errorText} from './types';
import {buildDraft, studyGuideText, type DraftCard, type OutputKind, type SourcePage} from './material-draft';

type Step = 'source' | 'review' | 'assign' | 'done';
const OUTPUTS: {key: OutputKind; label: string; note: string; Icon: typeof Layers}[] = [
  {key: 'quiz', label: 'Practice quiz', note: 'Server-scored questions from your reviewed terms', Icon: HelpCircle},
  {key: 'flashcards', label: 'Flashcards', note: 'Term and definition cards', Icon: Layers},
  {key: 'guide', label: 'Study guide', note: 'A guide assignment listing the reviewed terms', Icon: BookOpenCheck}
];

/**
 * Approved material-first creation (design 11 v2) followed by the approved
 * assignment setup/review (design 11). Lesson material is read locally in
 * the browser (PDF, Word, PowerPoint with slide order, photos via OCR, text
 * or paste). Drafts come only from explicit term/definition lines with their
 * source slide/page; generative AI is not connected and says so.
 */
export function TeacherCreate({user, onNavigate}: ScreenProps) {
  const [step, setStep] = useState<Step>('source');
  const [pages, setPages] = useState<SourcePage[]>([]), [paste, setPaste] = useState('');
  const [fileNote, setFileNote] = useState(''), [includeNotes, setIncludeNotes] = useState(false);
  const [output, setOutput] = useState<OutputKind>('quiz');
  const [cards, setCards] = useState<DraftCard[]>([]), [skipped, setSkipped] = useState(0), [notesFound, setNotesFound] = useState(false);
  const [title, setTitle] = useState(''), [subject, setSubject] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const [classes, setClasses] = useState<Classroom[]>([]);
  const [assign, setAssign] = useState({classId: '', dueDate: '', dueTime: '', instructions: ''});
  const [confirmed, setConfirmed] = useState(false);
  const [aiNote, setAiNote] = useState('');
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [result, setResult] = useState('');
  useEffect(() => { api<{items: Classroom[]}>('/classes').then((r) => setClasses(r.items.filter((c) => !c.archived && c.teacher.id === user.id))).catch(() => setClasses([])); }, [user.id]);
  const room = classes.find((c) => c.id === assign.classId);

  async function onFiles(e: ChangeEvent<HTMLInputElement>) {
    const files = e.target.files ? [...e.target.files] : [];
    if (!files.length) return;
    setBusy('extract'); setError(''); setFileNote('Reading your files in this browser…');
    try {
      const extracted = await extractFiles(files);
      const next = extracted.flatMap((f) => f.pages.map((p) => ({label: `${f.name} · ${p.label}`, text: p.text})));
      setPages(next); resetDraft();
      const warnings = extracted.reduce((n, f) => n + f.warnings.length, 0);
      setFileNote(`Read ${next.length} page${next.length === 1 ? '' : 's'}/slide${next.length === 1 ? '' : 's'} from ${extracted.length} file${extracted.length === 1 ? '' : 's'} locally${warnings ? ` (${warnings} warning${warnings === 1 ? '' : 's'})` : ''}. Nothing is uploaded until you save.`);
    } catch (err) { setFileNote(''); setError(errorText(err, 'That file could not be read.')); } finally { setBusy(''); e.target.value = ''; }
  }
  function resetDraft() { setCards([]); setReviewed(false); setConfirmed(false); setStep('source'); setAiNote(''); }
  function makeDraft() {
    const source = [...pages, ...(paste.trim() ? [{label: 'Pasted notes', text: paste}] : [])];
    if (!source.length) { setError('Add a file or paste lesson notes first.'); return; }
    const draft = buildDraft(source, {includeNotes});
    setNotesFound(draft.notesFound); setSkipped(draft.skipped);
    if (!draft.cards.length) { setError('No “term: definition” lines were found. Put one term per line, like “Osmosis: diffusion of water across a membrane”, then try again.'); return; }
    setError(''); setCards(draft.cards); setReviewed(false); setStep('review');
    if (!title) setTitle(source[0].label.replace(/ · .*$/, '').replace(/\.[a-z0-9]+$/i, ''));
  }
  function edit(i: number, field: 'prompt' | 'answer', value: string) { setCards((c) => c.map((x, j) => (j === i ? {...x, [field]: value} : x))); setReviewed(false); setConfirmed(false); }
  function remove(i: number) { setCards((c) => c.filter((_, j) => j !== i)); setReviewed(false); setConfirmed(false); }
  function setAssignField(field: keyof typeof assign, value: string) { setAssign((a) => ({...a, [field]: value})); setConfirmed(false); }

  async function publish() {
    if (!room || !assign.dueDate || !confirmed) return;
    setBusy('publish'); setError('');
    try {
      const clean = cards.filter((c) => c.prompt.trim() && c.answer.trim()).map((c) => ({prompt: c.prompt.trim(), answer: c.answer.trim()}));
      const sourceText = cards.map((c) => `[${c.source}] ${c.excerpt}`).join('\n').slice(0, 20000);
      const set = (await api<{item: {id: string}}>('/sets', {title: title.trim(), subject: subject.trim(), cards: clean, classId: room.id, sourceText})).item;
      await api(`/sets/${set.id}/publish`, {published: true});
      const kindLabel = output === 'quiz' ? 'Practice quiz' : output === 'flashcards' ? 'Flashcards' : 'Study guide';
      const instructions = output === 'guide' ? studyGuideText(title.trim(), cards) : [assign.instructions.trim(), `${kindLabel}: practice the “${title.trim()}” set in Study.`].filter(Boolean).join('\n\n');
      await api('/homework/assignments', {classId: room.id, title: `${title.trim()}${output === 'guide' ? ' study guide' : output === 'quiz' ? ' practice quiz' : ' flashcards'}`, subject: subject.trim() || room.subject, instructions, dueDate: assign.dueDate, ...(assign.dueTime ? {dueTime: assign.dueTime} : {})});
      setResult(`Published “${title.trim()}” to ${room.title} and assigned it, due ${assign.dueDate}${assign.dueTime ? ` at ${assign.dueTime}` : ''}.`);
      setStep('done');
    } catch (err) { setError(errorText(err, 'Could not publish. Nothing was assigned unless you see it in Assignments.')); } finally { setBusy(''); }
  }
  async function saveDraftOnly() {
    setBusy('draft'); setError('');
    try {
      await api('/sets', {title: title.trim(), subject: subject.trim(), cards: cards.map((c) => ({prompt: c.prompt.trim(), answer: c.answer.trim()})), sourceText: cards.map((c) => `[${c.source}] ${c.excerpt}`).join('\n').slice(0, 20000)});
      setResult(`Saved “${title.trim()}” as a private draft in your study sets. It is not shared with any class.`); setStep('done');
    } catch (err) { setError(errorText(err, 'Could not save the draft.')); } finally { setBusy(''); }
  }

  if (!user.verified) return <section className="create"><h1>Create from your material</h1><p>Your teacher account needs approval before you can publish to a class.</p></section>;
  const preview = cards.slice(0, 3);
  return <section className="create" aria-labelledby="create-title">
    <p className="today-crumb">Teaching space / Create</p>
    <h1 id="create-title">Start with your lesson material.</h1>
    <ol className="create-steps" aria-label="Progress">{['Material', 'Review draft', 'Assign'].map((s, i) => <li key={s} className={i <= ['source', 'review', 'assign', 'done'].indexOf(step) ? 'on' : ''}>{s}</li>)}</ol>
    {error && <p className="community-error" role="alert">{error}</p>}

    {step === 'source' && <div className="create-grid">
      <section className="community-card">
        <h2>1. Bring your notes</h2>
        <label className="create-drop"><Upload size={22} aria-hidden="true" /><span><strong>Upload lesson material</strong><small>PDF, Word (.docx), PowerPoint (.pptx), photos or text. Read in this browser.</small></span>
          <input type="file" aria-label="Upload lesson material" multiple accept=".pdf,.docx,.pptx,.txt,.md,.csv,image/*" onChange={(e) => void onFiles(e)} disabled={busy === 'extract'} /></label>
        {fileNote && <p role="status" className="community-muted">{fileNote}</p>}
        {pages.length > 0 && <ul className="create-pages">{pages.slice(0, 12).map((p) => <li key={p.label}><FileText size={14} aria-hidden="true" />{p.label}</li>)}{pages.length > 12 && <li>…and {pages.length - 12} more</li>}</ul>}
        {pages.some((p) => p.text.includes('\n\nSpeaker notes:\n')) && <label className="community-check"><input type="checkbox" checked={includeNotes} onChange={(e) => { setIncludeNotes(e.target.checked); resetDraft(); }} />Include PowerPoint speaker notes in the draft (shown with their slide).</label>}
        <label htmlFor="create-paste">Or paste notes</label>
        <textarea id="create-paste" rows={6} value={paste} onChange={(e) => { setPaste(e.target.value); }} placeholder={'Diffusion: movement from high to low concentration\nOsmosis: diffusion of water across a membrane'} />
      </section>
      <section className="community-card">
        <h2>2. What should students get?</h2>
        <div className="create-outputs" role="radiogroup" aria-label="Output">
          {OUTPUTS.map(({key, label, note, Icon}) => <button key={key} type="button" role="radio" aria-checked={output === key} className="library-mode" onClick={() => setOutput(key)}><Icon size={20} aria-hidden="true" /><span><strong>{label}</strong><small>{note}</small></span></button>)}
        </div>
        <button className="primary" onClick={makeDraft} disabled={busy === 'extract'}>Build draft from my notes</button>
        <button className="quiet" onClick={() => setAiNote('AI generation is not available. ClassAmigo only builds drafts from explicit term/definition lines in your material — it does not write questions from arbitrary notes.')}><Sparkles size={16} aria-hidden="true" />Generate with AI</button>
        {aiNote && <p role="status" className="create-ai-note">{aiNote}</p>}
      </section>
    </div>}

    {step === 'review' && <div className="create-review">
      <div className="community-card create-meta">
        <label htmlFor="create-title-input">Set title</label><input id="create-title-input" value={title} maxLength={120} onChange={(e) => { setTitle(e.target.value); setReviewed(false); }} />
        <label htmlFor="create-subject">Subject</label><input id="create-subject" value={subject} maxLength={60} onChange={(e) => setSubject(e.target.value)} />
        <p className="community-muted">{cards.length} draft item{cards.length === 1 ? '' : 's'} from explicit term lines. {skipped} line{skipped === 1 ? '' : 's'} without a clear term/definition were left out.{notesFound && !includeNotes ? ' Speaker notes were not used.' : ''}</p>
      </div>
      <ol className="create-cards">{cards.map((c, i) => <li key={i} className="community-card">
        <div className="create-card-fields">
          <label>Term<input aria-label={`Term ${i + 1}`} value={c.prompt} onChange={(e) => edit(i, 'prompt', e.target.value)} /></label>
          <label>Answer<input aria-label={`Answer ${i + 1}`} value={c.answer} onChange={(e) => edit(i, 'answer', e.target.value)} /></label>
        </div>
        <p className="create-excerpt"><strong>{c.source}:</strong> “{c.excerpt}”</p>
        <button className="quiet" onClick={() => remove(i)}>Remove</button>
      </li>)}</ol>
      <label className="community-check"><input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />I reviewed these terms and answers against my lesson material.</label>
      <div className="community-actions">
        <button className="secondary" onClick={() => setStep('source')}>Back to material</button>
        <button className="secondary" disabled={!reviewed || !title.trim() || busy !== '' || !cards.length} onClick={() => void saveDraftOnly()}>Save as private draft</button>
        <button className="primary" disabled={!reviewed || !title.trim() || !cards.length} onClick={() => setStep('assign')}>Continue to assignment →</button>
      </div>
    </div>}

    {step === 'assign' && <div className="create-grid">
      <section className="community-card">
        <h2>Assignment setup</h2>
        {classes.length === 0 ? <p>You don’t own any active classes yet. <button className="quiet" onClick={() => onNavigate('classes')}>Create a class</button></p> : <>
          <label htmlFor="assign-class">Class</label><select id="assign-class" value={assign.classId} onChange={(e) => setAssignField('classId', e.target.value)}><option value="">Choose one of your classes</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.title}{c.period ? ` · ${c.period}` : ''}</option>)}</select>
          <label htmlFor="assign-date">Due date</label><input id="assign-date" type="date" value={assign.dueDate} onChange={(e) => setAssignField('dueDate', e.target.value)} />
          <label htmlFor="assign-time">Due time (optional)</label><input id="assign-time" type="time" value={assign.dueTime} onChange={(e) => setAssignField('dueTime', e.target.value)} />
          <p className="community-muted">Times use the class time zone ({room?.timeZone ?? 'America/New_York'}).</p>
          {output !== 'guide' && <><label htmlFor="assign-notes">Instructions (optional)</label><textarea id="assign-notes" rows={3} value={assign.instructions} onChange={(e) => setAssignField('instructions', e.target.value)} /></>}
        </>}
      </section>
      <section className="community-card create-preview" aria-label="Review before publishing">
        <h2>Review</h2>
        <p className="today-kicker">TEACHER ONLY · SAMPLE OF YOUR ANSWER KEY</p>
        <ul>{preview.map((c, i) => <li key={i}><strong>{c.prompt}</strong> — {c.answer}</li>)}</ul>
        <p className="today-kicker">WHAT STUDENTS SEE ON TODAY</p>
        <article className="today-assigned">
          <div className="today-assigned-top"><span className="today-tag">TEACHER-ASSIGNED</span><span className="today-status">Not started</span></div>
          <h3>{title || 'Untitled'}{output === 'guide' ? ' study guide' : output === 'quiz' ? ' practice quiz' : ' flashcards'}</h3>
          <p>{room ? room.title : 'Choose a class'} · assigned by your teacher</p>
          <p><strong>{assign.dueDate ? `Due ${assign.dueDate}${assign.dueTime ? ` · ${assign.dueTime}` : ''}` : 'Choose a due date'}</strong></p>
        </article>
        <label className="community-check"><input type="checkbox" checked={confirmed} disabled={!room || !assign.dueDate} onChange={(e) => setConfirmed(e.target.checked)} />I checked the class, due date and answer key. Publish to {room ? room.title : 'this class'}.</label>
        <div className="community-actions">
          <button className="secondary" onClick={() => setStep('review')}>Back to draft</button>
          <button className="primary" disabled={!confirmed || !room || !assign.dueDate || busy !== ''} onClick={() => void publish()}>{busy === 'publish' ? 'Publishing…' : 'Publish and assign'}</button>
        </div>
      </section>
    </div>}

    {step === 'done' && <div className="community-card" role="status"><h2>Done.</h2><p>{result}</p><div className="community-actions"><button className="primary" onClick={() => onNavigate('home')}>Back to teaching home</button><button className="secondary" onClick={() => { setPages([]); setPaste(''); setTitle(''); resetDraft(); setResult(''); }}>Create another</button></div></div>}
  </section>;
}
