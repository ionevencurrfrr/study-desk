import { useEffect, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { api } from './api';
import type { Viewer } from './api';
import { extractFiles } from '../import';
import {TestMarkers} from './TestMarkers';

// This panel never invents cards. New cards are parsed only from notes the
// student pasted or extracted locally, and every save is an explicit action.
// Practice/challenge answers are scored by the server; the UI only displays
// the returned report.

interface StudyCard {
  id: string;
  prompt: string;
  answer: string;
}

interface SetShare {
  userId: string;
  permission: 'view' | 'edit';
  createdAt: string;
  user: Viewer | null;
}

interface StudySet {
  id: string;
  ownerId: string;
  owner: Viewer | null;
  classId: string | null;
  title: string;
  subject: string;
  sourceText: string;
  cards: StudyCard[];
  published: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  access: 'owner' | 'shared' | 'class' | 'parent' | 'admin' | string;
  permission: 'view' | 'edit' | string;
  canEdit: boolean;
  canPublish: boolean;
  canModerate?: boolean;
  openReportCount?: number;
  shares?: SetShare[];
}

interface ClassroomOption {
  id: string;
  title: string;
  subject?: string;
}

interface PracticeQuestion {
  id: string;
  prompt: string;
  options: string[] | null;
}

interface PracticeResultRow {
  questionId: string;
  prompt: string;
  yourAnswer: string;
  correctAnswer: string;
  correct: boolean;
}

interface PracticeStart {
  attemptId: string;
  mode: 'quiz';
  title: string;
  total: number;
  questions: PracticeQuestion[];
  disclaimer: string;
}

interface PracticeReport {
  attemptId: string;
  score: { correct: number; total: number; percent: number };
  results: PracticeResultRow[];
  disclaimer: string;
}

interface ChallengeView {
  id: string;
  setId: string;
  set: { id: string; title: string; subject: string; version: number };
  status: 'pending' | 'active' | 'completed' | 'declined' | 'cancelled';
  creator: Viewer;
  opponent: Viewer;
  questionCount: number;
  total: number;
  questions: PracticeQuestion[];
  createdAt: string;
  acceptedAt: string | null;
  completedAt: string | null;
  yourResponse: {
    correct: number;
    total: number;
    scorePercent: number;
    submittedAt: string;
    results: PracticeResultRow[];
  } | null;
  opponentSubmitted: boolean;
  opponentScore: { correct: number; total: number } | null;
  result: { winnerId: string | null; tied: boolean; scores: Record<string, number | null> } | null;
  mode: 'async';
  live: false;
  notice: string;
  disclaimer: string;
}

interface IssueReport {
  id: string;
  setId: string;
  setTitle: string;
  cardId: string | null;
  cardPrompt: string | null;
  reason: string;
  note: string;
  status: 'open' | 'resolved' | 'dismissed';
  createdAt: string;
  reporter: Viewer | null;
  disclaimer: string;
}

interface QuizDraft {
  kind: 'practice' | 'challenge';
  setId: string;
  attemptId?: string;
  challengeId?: string;
  title: string;
  questions: PracticeQuestion[];
  disclaimer: string;
}

const REASONS: { value: string; label: string }[] = [
  { value: 'wrong_answer', label: 'The answer looks wrong' },
  { value: 'unclear', label: 'The question is unclear' },
  { value: 'typo', label: 'Spelling or typing mistake' },
  { value: 'other', label: 'Something else' },
];

let draftCounter = 0;
function draftId() {
  draftCounter += 1;
  return `draft-${draftCounter}`;
}

interface ParsedCards {
  cards: { prompt: string; answer: string }[];
  skipped: number;
}

// Accept only explicit term/definition lines from the supplied notes. Any line
// without a separator stays in the source and is reported as skipped; we never
// guess an answer.
export function parseCardsFromNotes(source: string): ParsedCards {
  const cards: { prompt: string; answer: string }[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let prompt = '';
    let answer = '';
    const tab = line.indexOf('\t');
    const dash = line.search(/\s[–—-]\s/);
    const equals = line.indexOf('=');
    const colon = line.indexOf(':');
    const colonUsable = colon > 0 && !line.includes('://');
    if (tab > 0) {
      prompt = line.slice(0, tab);
      answer = line.slice(tab + 1);
    } else if (dash > 0) {
      const separator = line.slice(dash, dash + 3);
      prompt = line.slice(0, dash);
      answer = line.slice(dash + separator.length);
    } else if (equals > 0) {
      prompt = line.slice(0, equals);
      answer = line.slice(equals + 1);
    } else if (colonUsable) {
      prompt = line.slice(0, colon);
      answer = line.slice(colon + 1);
    }
    const cleanPrompt = prompt.trim();
    const cleanAnswer = answer.trim();
    if (!cleanPrompt || !cleanAnswer) {
      skipped += 1;
      continue;
    }
    const key = cleanPrompt.toLowerCase();
    if (seen.has(key)) {
      skipped += 1;
      continue;
    }
    seen.add(key);
    cards.push({ prompt: cleanPrompt, answer: cleanAnswer });
  }
  return { cards, skipped };
}

function displayName(user: Viewer | null | undefined) {
  return user?.displayName || user?.username || 'Classmate';
}

function accessLabel(set: StudySet) {
  if (set.access === 'owner') return 'Yours';
  if (set.access === 'class') return 'Class';
  if (set.access === 'parent') return 'Family view';
  if (set.access === 'admin') return 'Review view';
  return set.permission === 'edit' ? 'Shared · can edit' : 'Shared · view only';
}

export function StudySetsPanel({ user, childId }: { user: Viewer; childId?: string }) {
  const isParent = user.role === 'parent' && Boolean(childId);
  const canCreate = !isParent;
  const [sets, setSets] = useState<StudySet[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [editing, setEditing] = useState<StudySet | 'new' | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftSubject, setDraftSubject] = useState('');
  const [draftClassId, setDraftClassId] = useState('');
  const [draftSource, setDraftSource] = useState('');
  const [draftCards, setDraftCards] = useState<StudyCard[]>([]);
  const [importNote, setImportNote] = useState('');
  const [classes, setClasses] = useState<ClassroomOption[]>([]);
  const [classNote, setClassNote] = useState('');
  const [saving, setSaving] = useState(false);

  const [shareSetId, setShareSetId] = useState<string | null>(null);
  const [shareName, setShareName] = useState('');
  const [sharePermission, setSharePermission] = useState<'view' | 'edit'>('view');
  const [shareBusy, setShareBusy] = useState(false);

  const [flashcards, setFlashcards] = useState<{ setId: string; title: string; cards: StudyCard[]; index: number; shown: boolean } | null>(null);
  const [quizDraft, setQuizDraft] = useState<QuizDraft | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [practiceReport, setPracticeReport] = useState<PracticeReport | null>(null);
  const [challengeReport, setChallengeReport] = useState<ChallengeView | null>(null);
  const [practiceBusy, setPracticeBusy] = useState(false);

  const [challenges, setChallenges] = useState<ChallengeView[]>([]);
  const [challengeSetId, setChallengeSetId] = useState('');
  const [challengePeer, setChallengePeer] = useState('');
  const [challengeCount, setChallengeCount] = useState('5');
  const [challengeBusy, setChallengeBusy] = useState(false);

  const [reportTarget, setReportTarget] = useState<StudySet | null>(null);
  const [reportReason, setReportReason] = useState('wrong_answer');
  const [reportCardId, setReportCardId] = useState('');
  const [reportNote, setReportNote] = useState('');
  const [reportResult, setReportResult] = useState<IssueReport | null>(null);
  const [reportBusy, setReportBusy] = useState(false);
  const [moderationSet, setModerationSet] = useState<StudySet | null>(null);
  const [moderationReports, setModerationReports] = useState<IssueReport[]>([]);
  const [moderationError, setModerationError] = useState('');

  async function loadSets() {
    setLoading(true);
    setError('');
    try {
      const query = isParent ? `?childId=${encodeURIComponent(childId ?? '')}` : '';
      if (isParent && !childId) {
        setSets([]);
        setLoading(false);
        return;
      }
      const result = await api<{ items: StudySet[] }>(`/sets${query}`);
      setSets(result.items);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Study sets could not be loaded.');
    } finally {
      setLoading(false);
    }
  }

  async function loadChallenges() {
    if (user.role !== 'student' || !user.verified) return;
    try {
      const result = await api<{ items: ChallengeView[] }>('/challenges?box=all');
      setChallenges(result.items);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Challenges could not be loaded.');
    }
  }

  useEffect(() => {
    void loadSets();
    void loadChallenges();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.id, user.role, childId]);

  useEffect(() => {
    if (user.role !== 'teacher') return;
    let active = true;
    api<{ items: ClassroomOption[] }>('/classes')
      .then((result) => {
        if (active) setClasses(result.items);
      })
      .catch(() => {
        if (active) setClassNote('Classes could not be loaded. You can still save a personal set.');
      });
    return () => {
      active = false;
    };
  }, [user.role]);

  async function deleteSet(set:StudySet) {
    if(!window.confirm(`Delete ${set.title}? This removes its shared access too.`))return;
    setError('');
    try {await api(`/sets/${set.id}`,undefined,'DELETE');setNotice('Study set deleted.');setFlashcards(null);setQuizDraft(null);await loadSets();await loadChallenges();}
    catch(e){setError(e instanceof Error?e.message:'Could not delete this set.');}
  }

  function startNew() {
    setEditing('new');
    setDraftTitle('');
    setDraftSubject('');
    setDraftClassId('');
    setDraftSource('');
    setDraftCards([]);
    setImportNote('');
    setError('');
    setNotice('');
  }

  function startEdit(set: StudySet) {
    setEditing(set);
    setDraftTitle(set.title);
    setDraftSubject(set.subject);
    setDraftClassId(set.classId ?? '');
    setDraftSource(set.sourceText);
    setDraftCards(set.cards.map((card) => ({ ...card })));
    setImportNote('');
    setError('');
    setNotice('');
  }

  function closeEditor() {
    setEditing(null);
    setImportNote('');
  }

  async function handleFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = event.target.files ? [...event.target.files] : [];
    if (files.length === 0) return;
    setImportNote('Extracting files in this browser…');
    setError('');
    try {
      const extracted = await extractFiles(files);
      const text = extracted
        .map((file) => file.pages.map((page) => `${page.label}\n${page.text}`).join('\n\n'))
        .filter(Boolean)
        .join('\n\n');
      setDraftSource((current) => [current.trim(), text.trim()].filter(Boolean).join('\n\n'));
      const warningCount = extracted.reduce((count, file) => count + (file.warnings?.length ?? 0), 0);
      setImportNote(
        `Extracted ${extracted.length} file${extracted.length === 1 ? '' : 's'} locally${
          warningCount ? ` with ${warningCount} warning${warningCount === 1 ? '' : 's'}` : ''
        }. Review the notes, then build cards. Nothing has been uploaded yet.`
      );
    } catch (extractError) {
      setImportNote('');
      setError(extractError instanceof Error ? extractError.message : 'That file could not be read.');
    } finally {
      event.target.value = '';
    }
  }

  function buildCards() {
    const parsed = parseCardsFromNotes(draftSource);
    if (parsed.cards.length === 0) {
      setError('No term/definition pairs were found. Put each pair on its own line with a tab, dash, equals sign or colon.');
      return;
    }
    setDraftCards(parsed.cards.map((card) => ({ id: draftId(), ...card })));
    setError('');
    setImportNote(
      `Built ${parsed.cards.length} card${parsed.cards.length === 1 ? '' : 's'} from your notes${
        parsed.skipped ? `; ${parsed.skipped} line${parsed.skipped === 1 ? ' was' : 's were'} left in the source only` : ''
      }. Edit the cards before saving.`
    );
  }

  function updateCard(cardId: string, field: 'prompt' | 'answer', value: string) {
    setDraftCards((cards) => cards.map((card) => (card.id === cardId ? { ...card, [field]: value } : card)));
  }

  function removeCard(cardId: string) {
    setDraftCards((cards) => cards.filter((card) => card.id !== cardId));
  }

  async function saveSet(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (editing === null) return;
    if (!draftTitle.trim()) {
      setError('Give the study set a title.');
      return;
    }
    if (draftCards.length === 0) {
      setError('Add at least one card.');
      return;
    }
    if (draftCards.some((card) => !card.prompt.trim() || !card.answer.trim())) {
      setError('Every card needs a prompt and an answer.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const payloadCards = draftCards.map((card) =>
        card.id.startsWith('draft-')
          ? { prompt: card.prompt.trim(), answer: card.answer.trim() }
          : { id: card.id, prompt: card.prompt.trim(), answer: card.answer.trim() }
      );
      const payload = {
        title: draftTitle.trim(),
        subject: draftSubject.trim(),
        sourceText: draftSource,
        cards: payloadCards,
        ...(editing === 'new' && draftClassId ? { classId: draftClassId } : {}),
      };
      const saved =
        editing === 'new'
          ? await api<{ item: StudySet }>('/sets', payload, 'POST')
          : await api<{ item: StudySet }>(`/sets/${editing.id}`, payload, 'PATCH');
      setSets((current) => {
        const exists = current.some((set) => set.id === saved.item.id);
        return exists ? current.map((set) => (set.id === saved.item.id ? saved.item : set)) : [saved.item, ...current];
      });
      setEditing(null);
      setImportNote('');
      setNotice(editing === 'new' ? 'Study set saved. It stays private until you share or publish it.' : 'Changes saved.');
      if (challengeSetId === '') setChallengeSetId(saved.item.id);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'The study set could not be saved.');
    } finally {
      setSaving(false);
    }
  }

  async function publishSet(set: StudySet, published: boolean) {
    setError('');
    try {
      const result = await api<{ item: StudySet }>(`/sets/${set.id}/publish`, { published }, 'POST');
      setSets((current) => current.map((item) => (item.id === set.id ? result.item : item)));
      setNotice(published ? 'Published to the class.' : 'Set unpublished. It is a draft again.');
    } catch (publishError) {
      setError(publishError instanceof Error ? publishError.message : 'The set could not be published.');
    }
  }

  async function addShare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!shareSetId) return;
    setShareBusy(true);
    setError('');
    try {
      await api<{ item: SetShare }>(`/sets/${shareSetId}/shares`, {
        username: shareName.trim(),
        permission: sharePermission,
      }, 'POST');
      const refreshed = await api<{ item: StudySet }>(`/sets/${shareSetId}`);
      setSets((current) => current.map((set) => (set.id === shareSetId ? refreshed.item : set)));
      setShareName('');
      setNotice('Shared with that classmate.');
    } catch (shareError) {
      setError(shareError instanceof Error ? shareError.message : 'The set could not be shared.');
    } finally {
      setShareBusy(false);
    }
  }

  async function removeShare(setId: string, userId: string) {
    setError('');
    try {
      await api(`/sets/${setId}/shares/${userId}`, undefined, 'DELETE');
      const refreshed = await api<{ item: StudySet }>(`/sets/${setId}`);
      setSets((current) => current.map((set) => (set.id === setId ? refreshed.item : set)));
      setNotice('Sharing removed.');
    } catch (shareError) {
      setError(shareError instanceof Error ? shareError.message : 'Sharing could not be removed.');
    }
  }

  async function startFlashcards(set: StudySet) {
    setError('');
    setPracticeReport(null);
    setChallengeReport(null);
    if (isParent) {
      setFlashcards({ setId: set.id, title: set.title, cards: set.cards, index: 0, shown: false });
      return;
    }
    try {
      const result = await api<{ item: { setId: string; title: string; cards: StudyCard[] } }>(
        `/sets/${set.id}/practice`,
        { mode: 'flashcards' },
        'POST'
      );
      setFlashcards({ setId: set.id, title: result.item.title, cards: result.item.cards, index: 0, shown: false });
    } catch (startError) {
      setError(startError instanceof Error ? startError.message : 'Flashcards could not be started.');
    }
  }

  async function startQuiz(set: StudySet) {
    setError('');
    setFlashcards(null);
    setPracticeReport(null);
    setChallengeReport(null);
    setAnswers({});
    try {
      const result = await api<{ item: PracticeStart }>(`/sets/${set.id}/practice`, { mode: 'quiz', count: 10 }, 'POST');
      setQuizDraft({
        kind: 'practice',
        setId: set.id,
        attemptId: result.item.attemptId,
        title: result.item.title,
        questions: result.item.questions,
        disclaimer: result.item.disclaimer,
      });
    } catch (startError) {
      setError(startError instanceof Error ? startError.message : 'The quiz could not be started.');
    }
  }

  function answerQuestion(questionId: string, value: string) {
    setAnswers((current) => ({ ...current, [questionId]: value }));
  }

  async function submitQuiz() {
    if (!quizDraft) return;
    setPracticeBusy(true);
    setError('');
    try {
      if (quizDraft.kind === 'practice' && quizDraft.attemptId) {
        const result = await api<{ item: PracticeReport }>(`/practice/${quizDraft.attemptId}/submit`, { answers }, 'POST');
        setPracticeReport(result.item);
        setQuizDraft(null);
      } else if (quizDraft.kind === 'challenge' && quizDraft.challengeId) {
        const result = await api<{ item: ChallengeView }>(`/challenges/${quizDraft.challengeId}/answers`, { answers }, 'POST');
        setChallenges((current) => current.map((item) => (item.id === result.item.id ? result.item : item)));
        setChallengeReport(result.item);
        setQuizDraft(null);
      }
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Answers could not be submitted.');
    } finally {
      setPracticeBusy(false);
    }
  }

  async function createChallenge(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!challengeSetId) {
      setError('Choose a study set for the challenge.');
      return;
    }
    setChallengeBusy(true);
    setError('');
    const count = Number(challengeCount);
    try {
      const result = await api<{ item: ChallengeView }>('/challenges', {
        setId: challengeSetId,
        username: challengePeer.trim(),
        questionCount: Number.isInteger(count) && count >= 1 ? count : 5,
      });
      setChallenges((current) => [result.item, ...current]);
      setChallengePeer('');
      setNotice('Challenge sent. This is not a live match; your classmate answers when they can.');
    } catch (challengeError) {
      setError(challengeError instanceof Error ? challengeError.message : 'The challenge could not be created.');
    } finally {
      setChallengeBusy(false);
    }
  }

  async function challengeAction(challenge: ChallengeView, action: 'accept' | 'decline' | 'cancel') {
    setError('');
    try {
      const result = await api<{ item: ChallengeView }>(`/challenges/${challenge.id}/${action}`, {}, 'POST');
      setChallenges((current) => current.map((item) => (item.id === challenge.id ? result.item : item)));
      setNotice(
        action === 'accept'
          ? 'Challenge accepted. Answer when you are ready; your classmate does not need to be online.'
          : action === 'decline'
            ? 'Challenge declined.'
            : 'Challenge cancelled.'
      );
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'That challenge action failed.');
    }
  }

  function answerChallenge(challenge: ChallengeView) {
    setError('');
    setPracticeReport(null);
    setChallengeReport(null);
    setAnswers({});
    setQuizDraft({
      kind: 'challenge',
      setId: challenge.setId,
      challengeId: challenge.id,
      title: challenge.set.title,
      questions: challenge.questions,
      disclaimer: challenge.disclaimer,
    });
  }

  async function openReports(set: StudySet) {
    setModerationSet(set);
    setModerationReports([]);
    setModerationError('');
    try {
      const result = await api<{ items: IssueReport[] }>(`/sets/${set.id}/reports`);
      setModerationReports(result.items);
    } catch (reportError) {
      setModerationError(reportError instanceof Error ? reportError.message : 'Reports could not be loaded.');
    }
  }

  async function resolveReport(report: IssueReport, status: 'resolved' | 'dismissed') {
    if (!moderationSet) return;
    setModerationError('');
    try {
      const result = await api<{ item: IssueReport }>(
        `/sets/${moderationSet.id}/reports/${report.id}`,
        { status },
        'PATCH'
      );
      setModerationReports((current) => current.map((item) => (item.id === report.id ? result.item : item)));
    } catch (reportError) {
      setModerationError(reportError instanceof Error ? reportError.message : 'The report could not be updated.');
    }
  }

  function openReport(set: StudySet) {
    setReportTarget(set);
    setReportReason('wrong_answer');
    setReportCardId('');
    setReportNote('');
    setReportResult(null);
    setError('');
  }

  async function submitReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reportTarget) return;
    setReportBusy(true);
    setError('');
    try {
      const result = await api<{ item: IssueReport }>(`/sets/${reportTarget.id}/reports`, {
        reason: reportReason,
        ...(reportCardId ? { cardId: reportCardId } : {}),
        ...(reportNote.trim() ? { note: reportNote.trim() } : {}),
      }, 'POST');
      setReportResult(result.item);
      setReportTarget(null);
    } catch (reportError) {
      setError(reportError instanceof Error ? reportError.message : 'The issue could not be reported.');
    } finally {
      setReportBusy(false);
    }
  }

  const canReport = user.role === 'student' && !isParent;

  return (
    <section className="community-panel" aria-labelledby="study-sets-heading">
      <h2 id="study-sets-heading">Study sets</h2>
      <p className="community-muted">
        Private by default. Share with a named classmate or publish class material as a verified teacher. Cards come
        only from notes you paste or extract, and practice is scored on the server.
      </p>

      {error ? (
        <p className="community-error" role="alert">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="community-muted" role="status" aria-live="polite">
          {notice}
        </p>
      ) : null}

      {isParent && !childId ? (
        <div className="community-card">
          <h3>Choose a linked child</h3>
          <p className="community-muted">
            Open a linked child in the family panel to see the class sets and shared sets you are permitted to practice.
          </p>
        </div>
      ) : null}

      {!isParent ? (
        <div className="community-actions">
          {canCreate ? (
            <button type="button" className="primary" onClick={startNew}>
              New study set
            </button>
          ) : null}
          <button
            type="button"
            className="secondary"
            onClick={() => {
              void loadSets();
              void loadChallenges();
            }}
          >
            Refresh
          </button>
        </div>
      ) : null}

      {loading ? <p className="community-muted">Loading study sets…</p> : null}

      {!loading && sets.length === 0 && !(isParent && !childId) ? (
        <p className="community-muted">
          {isParent
            ? 'No published or shared sets are available for this child yet.'
            : 'No study sets yet. Create one from your notes.'}
        </p>
      ) : null}

      <div className="community-grid">
        {sets.map((set) => (
          <article className="community-card" key={set.id}>
            <h3>{set.title}</h3>
            <p className="community-muted">
              {set.subject || 'No subject'} · v{set.version} · {set.cards.length} card{set.cards.length === 1 ? '' : 's'}
            </p>
            <div className="community-actions">
              <span className="community-badge">{accessLabel(set)}</span>
              {set.classId ? (
                <span className="community-badge">{set.published ? 'Published to class' : 'Teacher draft'}</span>
              ) : (
                <span className="community-badge">Personal</span>
              )}
            </div>
            <p className="community-muted">Owner: {displayName(set.owner)}</p>
            <div className="community-actions">
              <button type="button" className="secondary" onClick={() => void startFlashcards(set)}>
                Flashcards
              </button>
              {!isParent ? (
                <button type="button" className="primary" onClick={() => void startQuiz(set)}>
                  Quiz practice
                </button>
              ) : null}
              {set.canEdit ? (
                <button type="button" className="quiet" onClick={() => startEdit(set)}>
                  Edit
                </button>
              ) : null}
              {set.access === 'owner' && !isParent && user.verified && !set.classId ? (
                <button
                  type="button"
                  className="quiet"
                  onClick={() => {
                    setShareSetId(shareSetId === set.id ? null : set.id);
                    setShareName('');
                    setSharePermission('view');
                  }}
                >
                  Share
                </button>
              ) : null}
              {set.access==='owner'&&set.canEdit&&<button type="button" className="quiet danger" aria-label={`Delete ${set.title}`} onClick={()=>void deleteSet(set)}>Delete set</button>}
              {set.canPublish && set.classId ? (
                <button type="button" className="quiet" onClick={() => void publishSet(set, !set.published)}>
                  {set.published ? 'Unpublish' : 'Publish to class'}
                </button>
              ) : null}
              {user.verified && (set.canModerate || (user.role === 'teacher' && set.canPublish && set.classId) || user.role==='admin') ? (
                <button type="button" className="quiet" onClick={() => void openReports(set)}>
                  Review reports <span aria-hidden="true">{set.openReportCount ? `(${set.openReportCount})` : ''}</span>
                </button>
              ) : null}
              {canReport && set.access !== 'owner' && (set.access === 'shared' || set.access === 'class') ? (
                <button type="button" className="quiet" onClick={() => openReport(set)}>
                  Report issue
                </button>
              ) : null}
            </div>

            {!isParent&&(!set.classId||set.published)&&<TestMarkers setId={set.id} version={set.version} cards={set.cards} canMark={user.role==='student'&&user.verified} canModerate={Boolean(user.verified&&(user.role==='admin'||(user.role==='teacher'&&set.canPublish)))}/>}
            {shareSetId === set.id ? (
              <form className="community-card" onSubmit={addShare} aria-label={`Share ${set.title}`}>
                <h4>Share with a known connection</h4>
                <p className="community-muted">Use an approved peer, linked family member or permitted teacher connection. Sharing never grants access to unrelated private work.</p>
                <label>
                  Classmate username to share with
                  <input value={shareName} maxLength={80} onChange={(event) => setShareName(event.target.value)} required />
                </label>
                <label>
                  Permission
                  <select
                    value={sharePermission}
                    onChange={(event) => setSharePermission(event.target.value === 'edit' ? 'edit' : 'view')}
                  >
                    <option value="view">View only</option>
                    <option value="edit">Can edit cards</option>
                  </select>
                </label>
                <div className="community-actions">
                  <button type="submit" className="primary" disabled={shareBusy}>
                    {shareBusy ? 'Sharing…' : 'Share set'}
                  </button>
                  <button type="button" className="quiet" onClick={() => setShareSetId(null)}>
                    Close
                  </button>
                </div>
                {set.shares && set.shares.length > 0 ? (
                  <ul>
                    {set.shares.map((share) => (
                      <li key={share.userId}>
                        {displayName(share.user)} · {share.permission}
                        <button type="button" className="quiet" onClick={() => void removeShare(set.id, share.userId)}>
                          Remove access
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="community-muted">Not shared with anyone yet.</p>
                )}
              </form>
            ) : null}
          </article>
        ))}
      </div>

      {editing ? (
        <form className="community-card" onSubmit={saveSet} aria-label={editing === 'new' ? 'New study set' : 'Edit study set'}>
          <h3>{editing === 'new' ? 'New study set' : `Edit ${editing.title}`}</h3>
          <label>
            Title
            <input value={draftTitle} onChange={(event) => setDraftTitle(event.target.value)} maxLength={120} required />
          </label>
          <label>
            Subject
            <input value={draftSubject} onChange={(event) => setDraftSubject(event.target.value)} maxLength={60} />
          </label>
          {user.role === 'teacher' ? (
            <div>
              <label htmlFor="study-set-class">Class</label>
              <select
                id="study-set-class"
                value={draftClassId}
                onChange={(event) => setDraftClassId(event.target.value)}
                disabled={editing !== 'new'}
              >
                <option value="">Personal set</option>
                {classes.map((classroom) => (
                  <option value={classroom.id} key={classroom.id}>
                    {classroom.title}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          {classNote ? <p className="community-muted">{classNote}</p> : null}
          <label>
            Notes
            <textarea
              value={draftSource}
              onChange={(event) => setDraftSource(event.target.value)}
              rows={8}
              maxLength={50000}
              placeholder={'One term and definition per line, for example:\nEvaporation\tLiquid water changing into vapor'}
            />
          </label>
          <label>
            Extract from a file (stays in this browser)
            <input type="file" accept=".pdf,.docx,.pptx,.txt,.md,.png,.jpg,.jpeg,.webp" multiple onChange={handleFiles} />
          </label>
          {importNote ? <p className="community-muted">{importNote}</p> : null}
          <div className="community-actions">
            <button type="button" className="secondary" onClick={buildCards}>
              Build cards from notes
            </button>
            <button type="button" className="quiet" onClick={() => setDraftCards([...draftCards, { id: draftId(), prompt: '', answer: '' }])}>
              Add card
            </button>
          </div>

          {draftCards.length === 0 ? (
            <p className="community-muted">No cards yet. Build them from the supplied notes or add one manually.</p>
          ) : (
            <ol>
              {draftCards.map((card, index) => (
                <li key={card.id}>
                  <label>
                    Card {index + 1} prompt
                    <input value={card.prompt} maxLength={500} onChange={(event) => updateCard(card.id, 'prompt', event.target.value)} />
                  </label>
                  <label>
                    Card {index + 1} answer
                    <input value={card.answer} maxLength={1000} onChange={(event) => updateCard(card.id, 'answer', event.target.value)} />
                  </label>
                  <button type="button" className="quiet" onClick={() => removeCard(card.id)}>
                    Remove card {index + 1}
                  </button>
                </li>
              ))}
            </ol>
          )}
          <div className="community-actions">
            <button type="submit" className="primary" disabled={saving}>
              {saving ? 'Saving…' : 'Save study set'}
            </button>
            <button type="button" className="quiet" onClick={closeEditor}>
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {flashcards ? (
        <div className="community-card" aria-label="Flashcard practice">
          <h3>Flashcards · {flashcards.title}</h3>
          <p className="community-muted">
            Card {flashcards.index + 1} of {flashcards.cards.length}
          </p>
          <p>{flashcards.cards[flashcards.index].prompt}</p>
          {flashcards.shown ? <p className="community-badge">{flashcards.cards[flashcards.index].answer}</p> : null}
          <div className="community-actions">
            <button type="button" className="primary" onClick={() => setFlashcards({ ...flashcards, shown: !flashcards.shown })}>
              {flashcards.shown ? 'Hide answer' : 'Show answer'}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={flashcards.index === 0}
              onClick={() => setFlashcards({ ...flashcards, index: flashcards.index - 1, shown: false })}
            >
              Previous card
            </button>
            <button
              type="button"
              className="secondary"
              disabled={flashcards.index >= flashcards.cards.length - 1}
              onClick={() => setFlashcards({ ...flashcards, index: flashcards.index + 1, shown: false })}
            >
              Next card
            </button>
            <button type="button" className="quiet" onClick={() => setFlashcards(null)}>
              Close flashcards
            </button>
          </div>
          <p className="community-muted">Flashcards are review only and do not create a scored practice event.</p>
        </div>
      ) : null}

      {quizDraft ? (
        <div className="community-card" role="region" aria-label={quizDraft.kind === 'challenge' ? 'Challenge questions' : 'Practice quiz'}>
          <h3>{quizDraft.kind === 'challenge' ? 'Challenge' : 'Quiz'} · {quizDraft.title}</h3>
          <p className="community-muted">
            Answers are checked on the server. Correct answers appear only after you submit.
          </p>
          {quizDraft.questions.map((question, index) => (
            <fieldset key={question.id}>
              <legend>
                {index + 1}. {question.prompt}
              </legend>
              {question.options ? (
                question.options.map((option) => (
                  <label key={option}>
                    <input
                      type="radio"
                      name={`question-${question.id}`}
                      value={option}
                      checked={answers[question.id] === option}
                      onChange={() => answerQuestion(question.id, option)}
                    />
                    {option}
                  </label>
                ))
              ) : (
                <label>
                  Your answer
                  <input value={answers[question.id] ?? ''} onChange={(event) => answerQuestion(question.id, event.target.value)} />
                </label>
              )}
            </fieldset>
          ))}
          <div className="community-actions">
            <button type="button" className="primary" onClick={() => void submitQuiz()} disabled={practiceBusy}>
              {practiceBusy ? 'Submitting…' : 'Submit answers'}
            </button>
            <button type="button" className="quiet" onClick={() => setQuizDraft(null)}>
              Cancel
            </button>
          </div>
          <p className="community-muted">{quizDraft.disclaimer}</p>
        </div>
      ) : null}

      {practiceReport ? (
        <div className="community-card" role="status" aria-label="Practice report">
          <h3>Practice report</h3>
          <p>
            Score: {practiceReport.score.correct} / {practiceReport.score.total} ({practiceReport.score.percent}%)
          </p>
          <p className="community-muted">{practiceReport.disclaimer}</p>
          <ol>
            {practiceReport.results.map((result) => (
              <li key={result.questionId}>
                <strong>{result.correct ? 'Correct' : 'Review'}:</strong> {result.prompt}
                <div className="community-muted">
                  Your answer: {result.yourAnswer || '(blank)'} · Correct answer: {result.correctAnswer}
                </div>
              </li>
            ))}
          </ol>
          <button type="button" className="quiet" onClick={() => setPracticeReport(null)}>
            Close report
          </button>
        </div>
      ) : null}

      {challengeReport ? (
        <div className="community-card" role="status" aria-label="Challenge report">
          <h3>Challenge report</h3>
          {challengeReport.yourResponse ? (
            <p>
              You scored {challengeReport.yourResponse.correct} / {challengeReport.yourResponse.total}.
            </p>
          ) : (
            <p className="community-muted">You have not submitted answers for this challenge yet.</p>
          )}
          <p className="community-muted">{challengeReport.notice}</p>
          {challengeReport.status === 'completed' && challengeReport.result ? (
            <p>
              {displayName(challengeReport.creator)} {challengeReport.result.scores[challengeReport.creator.id] ?? 0} ·{' '}
              {displayName(challengeReport.opponent)} {challengeReport.result.scores[challengeReport.opponent.id] ?? 0}
              {challengeReport.result.tied ? ' · Tie' : ''}
            </p>
          ) : challengeReport.yourResponse ? (
            <p className="community-muted">Waiting for the other student. You can close this page and return later.</p>
          ) : null}
          <p className="community-muted">{challengeReport.disclaimer}</p>
          <button type="button" className="quiet" onClick={() => setChallengeReport(null)}>
            Close report
          </button>
        </div>
      ) : null}

      {moderationSet ? (
        <div className="community-card" aria-label="Reported issues">
          <h3>Reported issues · {moderationSet.title}</h3>
          {moderationError ? <p className="community-error">{moderationError}</p> : null}
          {moderationReports.length === 0 ? <p className="community-muted">No reports for this set.</p> : null}
          <ul>
            {moderationReports.map((report) => (
              <li key={report.id}>
                <strong>{REASONS.find((reason) => reason.value === report.reason)?.label ?? report.reason}</strong>
                {report.cardPrompt ? <span> · {report.cardPrompt}</span> : null}
                <div className="community-muted">
                  {report.note || 'No note'} · reported by {displayName(report.reporter)} · {report.status}
                </div>
                <div className="community-muted">{report.disclaimer}</div>
                {report.status === 'open' ? (
                  <div className="community-actions">
                    <button type="button" className="secondary" onClick={() => void resolveReport(report, 'resolved')}>
                      Mark resolved
                    </button>
                    <button type="button" className="quiet" onClick={() => void resolveReport(report, 'dismissed')}>
                      Dismiss
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
          <button type="button" className="quiet" onClick={() => setModerationSet(null)}>
            Close reports
          </button>
        </div>
      ) : null}

      {reportTarget ? (
        <form className="community-card" onSubmit={submitReport} aria-label={`Report an issue in ${reportTarget.title}`}>
          <h3>Report an issue</h3>
          <p className="community-muted">
            Only shared or published material can be reported. This is a student report; it is not an official grade
            or verified answer key.
          </p>
          <label>
            What is wrong?
            <select value={reportReason} onChange={(event) => setReportReason(event.target.value)}>
              {REASONS.map((reason) => (
                <option value={reason.value} key={reason.value}>
                  {reason.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Card
            <select value={reportCardId} onChange={(event) => setReportCardId(event.target.value)}>
              <option value="">Whole set</option>
              {reportTarget.cards.map((card) => (
                <option value={card.id} key={card.id}>
                  {card.prompt}
                </option>
              ))}
            </select>
          </label>
          <label>
            Note (optional)
            <textarea value={reportNote} onChange={(event) => setReportNote(event.target.value)} rows={3} maxLength={1000} />
          </label>
          <div className="community-actions">
            <button type="submit" className="primary" disabled={reportBusy}>
              {reportBusy ? 'Sending…' : 'Send report'}
            </button>
            <button type="button" className="quiet" onClick={() => setReportTarget(null)}>
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {reportResult ? (
        <div className="community-card" role="status">
          <h3>Report sent</h3>
          <p className="community-muted">{reportResult.disclaimer}</p>
          <button type="button" className="quiet" onClick={() => setReportResult(null)}>
            Close
          </button>
        </div>
      ) : null}

      {user.role === 'student' ? (
        <section className="community-panel" aria-labelledby="challenges-heading">
          <h3 id="challenges-heading">Peer challenges</h3>
          <p className="community-muted">
            Not live. Each student answers on their own time; scores appear after both submit. Challenges require a
            mutually accepted classmate who can also see the set.
          </p>
          <form className="community-card" onSubmit={createChallenge} aria-label="Create a peer challenge">
            <h4>Invite a classmate</h4>
            <label>
              Study set
              <select value={challengeSetId} onChange={(event) => setChallengeSetId(event.target.value)} required>
                <option value="">Choose a set</option>
                {sets.map((set) => (
                  <option value={set.id} key={set.id}>
                    {set.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Classmate username for this challenge
              <input value={challengePeer} maxLength={80} onChange={(event) => setChallengePeer(event.target.value)} required />
            </label>
            <label>
              Questions
              <input
                type="number"
                min={1}
                max={30}
                value={challengeCount}
                onChange={(event) => setChallengeCount(event.target.value)}
              />
            </label>
            <button type="submit" className="primary" disabled={challengeBusy}>
              {challengeBusy ? 'Sending…' : 'Send challenge'}
            </button>
          </form>

          {challenges.length === 0 ? <p className="community-muted">No challenges yet.</p> : null}
          <div className="community-grid">
            {challenges.map((challenge) => (
              <article className="community-card" key={challenge.id}>
                <h4>{challenge.set.title}</h4>
                <div className="community-actions">
                  <span className="community-badge">{challenge.status}</span>
                  <span className="community-badge">Async · not live</span>
                </div>
                <p className="community-muted">
                  {displayName(challenge.creator)} challenged {displayName(challenge.opponent)} · {challenge.total}{' '}
                  question{challenge.total === 1 ? '' : 's'}
                </p>
                {challenge.status === 'pending' && challenge.opponent.id === user.id ? (
                  <div className="community-actions">
                    <button type="button" className="primary" onClick={() => void challengeAction(challenge, 'accept')}>
                      Accept challenge
                    </button>
                    <button type="button" className="quiet" onClick={() => void challengeAction(challenge, 'decline')}>
                      Decline
                    </button>
                  </div>
                ) : null}
                {['pending','active'].includes(challenge.status) && challenge.creator.id === user.id ? (
                  <button type="button" className="quiet" onClick={() => void challengeAction(challenge, 'cancel')}>
                    Cancel challenge
                  </button>
                ) : null}
                {challenge.status === 'active' && !challenge.yourResponse ? (
                  <button type="button" className="primary" onClick={() => answerChallenge(challenge)}>
                    Answer challenge
                  </button>
                ) : null}
                {challenge.status === 'active' && challenge.yourResponse ? (
                  <p className="community-muted">
                    Your score: {challenge.yourResponse.correct} / {challenge.yourResponse.total}. Waiting for{' '}
                    {displayName(challenge.opponent)}.
                  </p>
                ) : null}
                {challenge.status === 'completed' && challenge.result ? (
                  <p>
                    {displayName(challenge.creator)}: {challenge.result.scores[challenge.creator.id] ?? 0} /{' '}
                    {challenge.total} · {displayName(challenge.opponent)}:{' '}
                    {challenge.result.scores[challenge.opponent.id] ?? 0} / {challenge.total}
                    {challenge.result.tied ? ' · Tie' : ''}
                  </p>
                ) : null}
                <button
                  type="button"
                  className="quiet"
                  onClick={async () => {
                    try {
                      const result = await api<{ item: ChallengeView }>(`/challenges/${challenge.id}`);
                      setChallenges((current) => current.map((item) => (item.id === challenge.id ? result.item : item)));
                      setChallengeReport(result.item);
                    } catch (challengeError) {
                      setError(challengeError instanceof Error ? challengeError.message : 'The challenge could not be loaded.');
                    }
                  }}
                >
                  View details
                </button>
              </article>
            ))}
          </div>
        </section>
      ) : null}
    </section>
  );
}
