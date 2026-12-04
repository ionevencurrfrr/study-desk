import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from './api';
import type { Viewer } from './api';

// FamilyPanel covers three real roles:
// - parent: request a guardian link, follow permitted child homework, quiz from
//   permitted published/shared sets;
// - student: see and end guardian links that name them;
// - verified admin: review pending requests and approve/revoke links.
// It never displays peer messages, personal notes or a child's personal tasks.

interface FamilyLink {
  id: string;
  parentId: string;
  childId: string;
  status: 'pending' | 'approved' | 'revoked';
  relationship: string;
  requestedAt: string;
  approvedAt: string | null;
  revokedAt: string | null;
  parent: Viewer | null;
  child: Viewer | null;
}

interface ChildLink {
  linkId: string;
  linkedAt: string;
  child: Viewer;
}

interface ParentHomework {
  id: string;
  childId: string;
  title: string;
  subject: string;
  instructions: string;
  dueDate: string;
  dueTime: string | null;
  dueStatus: string;
  className: string | null;
  done: boolean;
  doneAt: string | null;
  submitted: boolean;
  submittedAt: string | null;
  submissionText: string;
  feedback: { id: string; text: string; teacherName: string; createdAt: string }[];
}

interface QuizSummary {
  id: string;
  title: string;
  subject: string;
  className: string | null;
  cardCount: number;
  version: number;
  keysIncluded: boolean;
}

interface QuizSet {
  id: string;
  title: string;
  subject: string;
  className: string | null;
  cards: { id: string; prompt: string; answer: string }[];
  keyLabel: string;
  notice: string;
}

interface QuizResult {
  score: { correct: number; total: number };
  results: { cardId: string; answer: string; expected: string; correct: boolean }[];
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : 'That action could not be completed.';
}

function displayName(user: Viewer | null) {
  return user?.displayName || user?.username || 'Account';
}

function when(value: string | null) {
  if (!value) return '';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

export function FamilyPanel({ user }: { user: Viewer }) {
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);

  const [requests, setRequests] = useState<FamilyLink[]>([]);
  const [links, setLinks] = useState<FamilyLink[]>([]);
  const [children, setChildren] = useState<ChildLink[]>([]);
  const [selectedChild, setSelectedChild] = useState('');
  const [childHomework, setChildHomework] = useState<ParentHomework[]>([]);
  const [quizSets, setQuizSets] = useState<QuizSummary[]>([]);
  const [selectedSet, setSelectedSet] = useState('');
  const [quiz, setQuiz] = useState<QuizSet | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [quizResult, setQuizResult] = useState<QuizResult | null>(null);

  const [childUsername, setChildUsername] = useState('');
  const [relationship, setRelationship] = useState('');
  const [adminStatus, setAdminStatus] = useState<'pending' | 'approved' | 'revoked' | ''>('pending');

  const loadParentRequests = useCallback(async () => {
    const response = await api<{ items: FamilyLink[] }>('/family/requests');
    setRequests(response.items);
  }, []);

  const loadChildren = useCallback(async () => {
    const response = await api<{ items: ChildLink[] }>('/family/children');
    setChildren(response.items);
    setSelectedChild((current) => (
      response.items.some((item) => item.child.id === current)
        ? current
        : response.items[0]?.child.id ?? ''
    ));
  }, []);

  const loadAdminRequests = useCallback(async () => {
    const query = adminStatus ? `?status=${adminStatus}` : '';
    const response = await api<{ items: FamilyLink[] }>(`/family/requests${query}`);
    setRequests(response.items);
  }, [adminStatus]);

  const loadStudentLinks = useCallback(async () => {
    const response = await api<{ items: FamilyLink[] }>('/family/links');
    setLinks(response.items);
  }, []);

  useEffect(() => {
    if (user.role !== 'parent') return;
    let active = true;
    setLoading(true);
    setError('');
    Promise.all([
      api<{ items: FamilyLink[] }>('/family/requests'),
      api<{ items: ChildLink[] }>('/family/children')
    ]).then(([requestResponse, childResponse]) => {
      if (!active) return;
      setRequests(requestResponse.items);
      setChildren(childResponse.items);
      setSelectedChild((current) => (
        childResponse.items.some((item) => item.child.id === current)
          ? current
          : childResponse.items[0]?.child.id ?? ''
      ));
    }).catch((loadError) => {
      if (active) setError(messageOf(loadError));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [user.role]);

  useEffect(() => {
    if (user.role !== 'student') return;
    let active = true;
    setLoading(true);
    api<{ items: FamilyLink[] }>('/family/links')
      .then((response) => { if (active) setLinks(response.items); })
      .catch((loadError) => { if (active) setError(messageOf(loadError)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [user.role]);

  useEffect(() => {
    if (user.role !== 'admin' || !user.verified) return;
    let active = true;
    setLoading(true);
    setError('');
    const query = adminStatus ? `?status=${adminStatus}` : '';
    api<{ items: FamilyLink[] }>(`/family/requests${query}`)
      .then((response) => { if (active) setRequests(response.items); })
      .catch((loadError) => { if (active) setError(messageOf(loadError)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [user.role, user.verified, adminStatus]);

  useEffect(() => {
    if (user.role !== 'parent' || !selectedChild) {
      setChildHomework([]);
      setQuizSets([]);
      setSelectedSet('');
      setQuiz(null);
      return;
    }
    let active = true;
    setLoading(true);
    setError('');
    setSelectedSet('');
    setQuiz(null);
    setQuizResult(null);
    setAnswers({});
    Promise.all([
      api<{ items: ParentHomework[] }>(`/family/children/${selectedChild}/homework`),
      api<{ items: QuizSummary[] }>(`/family/children/${selectedChild}/quiz-sets`)
    ]).then(([homeworkResponse, setResponse]) => {
      if (!active) return;
      setChildHomework(homeworkResponse.items);
      setQuizSets(setResponse.items);
    }).catch((loadError) => {
      if (active) setError(messageOf(loadError));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [user.role, selectedChild]);

  useEffect(() => {
    if (!selectedChild || !selectedSet) return;
    let active = true;
    setLoading(true);
    setError('');
    setQuizResult(null);
    setAnswers({});
    setQuiz(null);
    api<{ item: QuizSet }>(`/family/children/${selectedChild}/quiz-sets/${selectedSet}`)
      .then((response) => { if (active) setQuiz(response.item); })
      .catch((loadError) => { if (active) setError(messageOf(loadError)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [selectedChild, selectedSet]);

  async function requestLink(event: FormEvent) {
    event.preventDefault();
    setError('');
    setNotice('');
    if (!childUsername.trim()) {
      setError('Enter your child’s exact username.');
      return;
    }
    try {
      await api('/family/requests', { childUsername, relationship });
      setChildUsername('');
      setRelationship('');
      setNotice('Family link request submitted. A verified administrator must approve it.');
      await loadParentRequests();
      await loadChildren();
    } catch (requestError) {
      setError(messageOf(requestError));
    }
  }

  async function cancelRequest(link: FamilyLink) {
    setError('');
    setNotice('');
    try {
      await api(`/family/links/${link.id}`, undefined, 'DELETE');
      setNotice('Family request withdrawn.');
      await loadParentRequests();
      await loadChildren();
    } catch (cancelError) {
      setError(messageOf(cancelError));
    }
  }

  async function decide(link: FamilyLink, status: 'approved' | 'revoked') {
    setError('');
    setNotice('');
    try {
      await api(`/family/requests/${link.id}`, { status }, 'PATCH');
      setNotice(
        status === 'approved'
          ? `Link approved for ${displayName(link.child)}. The parent account is verified as part of approval.`
          : `Link revoked for ${displayName(link.child)}. Access ends immediately.`
      );
      await loadAdminRequests();
    } catch (decisionError) {
      setError(messageOf(decisionError));
    }
  }

  async function revokeMyLink(link: FamilyLink) {
    setError('');
    setNotice('');
    try {
      await api(`/family/links/${link.id}`, undefined, 'DELETE');
      setNotice('Guardian link revoked.');
      await loadStudentLinks();
    } catch (revokeError) {
      setError(messageOf(revokeError));
    }
  }

  async function checkQuiz(event: FormEvent) {
    event.preventDefault();
    if (!selectedChild || !selectedSet) return;
    setError('');
    try {
      const payload = {
        answers: quiz?.cards.map((card) => ({ cardId: card.id, answer: answers[card.id] ?? '' })) ?? []
      };
      const response = await api<{ item: QuizResult }>(
        `/family/children/${selectedChild}/quiz-sets/${selectedSet}/check`,
        payload
      );
      setQuizResult(response.item);
    } catch (checkError) {
      setError(messageOf(checkError));
    }
  }

  const heading = user.role === 'parent'
    ? 'Family homework'
    : user.role === 'student'
      ? 'My guardian links'
      : user.role === 'admin'
        ? 'Family link requests'
        : 'Family links';

  return (
    <section className="community-panel" aria-labelledby="family-heading">
      <h2 id="family-heading">{heading}</h2>
      {error ? <p className="community-error" role="alert">{error}</p> : null}
      {notice ? <p className="community-muted" role="status">{notice}</p> : null}

      {user.role === 'parent' ? (
        <>
          <form className="community-card" onSubmit={requestLink} aria-label="Request a family link">
            <h3>Request a guardian link</h3>
            <p className="community-muted">
              A verified administrator reviews every request. Knowing a username or class code is not proof of
              guardianship, and a parent cannot claim their own account.
            </p>
            <label htmlFor="family-child-username">Child’s username</label>
            <input
              id="family-child-username"
              value={childUsername}
              onChange={(event) => setChildUsername(event.target.value)}
              required
              maxLength={80}
              autoComplete="off"
            />
            <label htmlFor="family-relationship">Relationship (optional)</label>
            <input
              id="family-relationship"
              value={relationship}
              onChange={(event) => setRelationship(event.target.value)}
              maxLength={60}
            />
            <div className="community-actions">
              <button className="primary" type="submit">Request family link</button>
            </div>
          </form>

          <div className="community-card">
            <h3>Your family link requests</h3>
            {requests.length === 0 ? <p className="community-muted">No family link requests yet.</p> : null}
            <ul>
              {requests.map((link) => (
                <li key={link.id}>
                  <div className="community-row">
                    <strong>{displayName(link.child)}</strong>
                    <span className="community-badge">{link.status}</span>
                    <span className="community-muted">Requested {when(link.requestedAt)}</span>
                  </div>
                  {link.status === 'pending' ? (
                    <div className="community-actions">
                      <button className="quiet" type="button" onClick={() => { void cancelRequest(link); }}>
                        Withdraw request for {displayName(link.child)}
                      </button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>

          <div className="community-card">
            <h3>Linked children</h3>
            {loading && children.length === 0 ? <p className="community-muted">Loading linked children…</p> : null}
            {!loading && children.length === 0 ? (
              <p className="community-muted">
                No approved child links yet. Homework appears only after a verified administrator approves a request.
              </p>
            ) : null}
            {children.length > 0 ? (
              <>
                <label htmlFor="family-child-select">Choose child</label>
                <select
                  id="family-child-select"
                  value={selectedChild}
                  onChange={(event) => setSelectedChild(event.target.value)}
                >
                  {children.map((item) => (
                    <option key={item.child.id} value={item.child.id}>{item.child.displayName}</option>
                  ))}
                </select>

                <h4>{displayName(children.find((item) => item.child.id === selectedChild)?.child ?? null)}’s homework</h4>
                <p className="community-muted">
                  Only class assignments from approved classes are shown. Personal homework, private notes and peer
                  messages are not available to guardians.
                </p>
                {childHomework.length === 0 ? (
                  <p className="community-muted">No permitted homework is currently listed.</p>
                ) : (
                  <div className="community-grid">
                    {childHomework.map((item) => (
                      <article className="community-card" key={item.id} aria-labelledby={`family-homework-${item.id}`}>
                        <div className="community-row">
                          <h5 id={`family-homework-${item.id}`}>{item.title}</h5>
                          <span className="community-badge">Teacher assignment</span>
                          <span className="community-badge">{item.dueStatus}</span>
                        </div>
                        <p className="community-muted">
                          {item.subject ? `${item.subject} · ` : ''}Due {item.dueDate}
                          {item.dueTime ? ` at ${item.dueTime}` : ''}
                          {item.className ? ` · ${item.className}` : ''}
                        </p>
                        {item.instructions ? <p>{item.instructions}</p> : null}
                        <ul aria-label={`Permitted status for ${item.title}`}>
                          <li>{item.done ? `Done (self-reported) ${when(item.doneAt)}` : 'Not marked done'}</li>
                          <li>
                            {item.submitted
                              ? `Submission received ${when(item.submittedAt)}`
                              : 'No submission received'}
                          </li>
                          <li>
                            {item.feedback.length
                              ? `Teacher feedback: ${item.feedback[item.feedback.length - 1].text}`
                              : 'No teacher feedback yet'}
                          </li>
                        </ul>
                        {item.submitted && item.submissionText ? (
                          <p><strong>Received work:</strong> {item.submissionText}</p>
                        ) : null}
                        {item.feedback.length > 0 ? (
                          <ul>
                            {item.feedback.map((entry) => (
                              <li key={entry.id}>{entry.text} — {entry.teacherName}</li>
                            ))}
                          </ul>
                        ) : null}
                      </article>
                    ))}
                  </div>
                )}

                <h4>Quiz from permitted study sets</h4>
                <p className="community-muted">
                  Published class sets and sets explicitly shared with your child are available. Draft test keys are
                  never exposed.
                </p>
                {quizSets.length === 0 ? (
                  <p className="community-muted">No permitted quiz sets for this child.</p>
                ) : (
                  <div className="community-actions">
                    {quizSets.map((set) => (
                      <button
                        key={set.id}
                        type="button"
                        className={selectedSet === set.id ? 'primary' : 'secondary'}
                        aria-pressed={selectedSet === set.id}
                        onClick={() => setSelectedSet(set.id)}
                      >
                        Open quiz: {set.title}
                      </button>
                    ))}
                  </div>
                )}

                {quiz ? (
                  <form className="community-card" onSubmit={checkQuiz} aria-label={`Parent quiz for ${quiz.title}`}>
                    <h5>{quiz.title}</h5>
                    <p className="community-muted">{quiz.cards.length} questions · {quiz.keyLabel}</p>
                    {quiz.cards.map((card) => (
                      <div key={card.id}>
                        <label htmlFor={`quiz-${card.id}`}>{card.prompt}</label>
                        <input
                          id={`quiz-${card.id}`}
                          value={answers[card.id] ?? ''}
                          onChange={(event) => setAnswers({ ...answers, [card.id]: event.target.value })}
                        />
                      </div>
                    ))}
                    <div className="community-actions">
                      <button className="primary" type="submit">Check quiz answers</button>
                    </div>
                    {quizResult ? (
                      <div role="status">
                        <p>Quiz score: {quizResult.score.correct} of {quizResult.score.total}</p>
                        <ul>
                          {quizResult.results.map((result) => {
                            const card = quiz.cards.find((item) => item.id === result.cardId);
                            return (
                              <li key={result.cardId}>
                                {card?.prompt ?? result.cardId}: {result.correct ? 'Correct' : `Expected ${result.expected}`}
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    ) : (
                      <p className="community-muted">Answers stay hidden until you check the quiz.</p>
                    )}
                  </form>
                ) : null}
              </>
            ) : null}
          </div>
        </>
      ) : null}

      {user.role === 'student' ? (
        <div className="community-card">
          <h3>Guardians linked to you</h3>
          <p className="community-muted">
            Your school must approve guardian links. You can end a pending or approved link at any time.
          </p>
          {loading ? <p className="community-muted">Loading guardian links…</p> : null}
          {!loading && links.length === 0 ? <p className="community-muted">No guardian links name your account.</p> : null}
          <ul>
            {links.map((link) => (
              <li key={link.id}>
                <div className="community-row">
                  <strong>{displayName(link.parent)}</strong>
                  <span className="community-badge">{link.status}</span>
                  {link.relationship ? <span className="community-muted">{link.relationship}</span> : null}
                </div>
                {link.status !== 'revoked' ? (
                  <div className="community-actions">
                    <button className="quiet" type="button" onClick={() => { void revokeMyLink(link); }}>
                      Revoke link with {displayName(link.parent)}
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {user.role === 'admin' ? (
        <div className="community-card">
          <h3>Requests to review</h3>
          <p className="community-muted">
            Approving a link also verifies the parent account, because approved family access requires a verified
            parent. Administrators cannot approve their own link.
          </p>
          <label htmlFor="family-request-status">Link status</label>
          <select
            id="family-request-status"
            value={adminStatus}
            onChange={(event) => setAdminStatus(event.target.value as 'pending' | 'approved' | 'revoked' | '')}
          >
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="revoked">Revoked</option>
            <option value="">All</option>
          </select>
          {loading ? <p className="community-muted">Loading family requests…</p> : null}
          {!loading && requests.length === 0 ? <p className="community-muted">No family requests in this view.</p> : null}
          <ul>
            {requests.map((link) => (
              <li key={link.id}>
                <div className="community-row">
                  <strong>{displayName(link.child)}</strong>
                  <span className="community-muted">child of {displayName(link.parent)}</span>
                  <span className="community-badge">{link.status}</span>
                  <span className="community-muted">Requested {when(link.requestedAt)}</span>
                </div>
                {link.relationship ? <p className="community-muted">Relationship: {link.relationship}</p> : null}
                <div className="community-actions">
                  {link.status === 'pending' ? (
                    <button className="primary" type="button" onClick={() => { void decide(link, 'approved'); }}>
                      Approve link for {displayName(link.child)}
                    </button>
                  ) : null}
                  {link.status !== 'revoked' ? (
                    <button className="quiet" type="button" onClick={() => { void decide(link, 'revoked'); }}>
                      Revoke link for {displayName(link.child)}
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {user.role === 'teacher' ? (
        <p className="community-muted">
          Family links are managed by parents, students and verified administrators. Teachers do not get guardian
          access to student work.
        </p>
      ) : null}
    </section>
  );
}

export default FamilyPanel;
