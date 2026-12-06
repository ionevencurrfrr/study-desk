// Response shapes of the real community API used by the integrated design
// screens. Mirrors server/*-api.md; panels keep their own local copies.
import type {Viewer} from './api';

export type Navigate = (view: string, focus?: Record<string, string>) => void;
export interface ScreenProps {user: Viewer; onNavigate: Navigate; focus?: Record<string, string>}

export interface Feedback {id: string; text: string; teacherId?: string; teacherName: string; createdAt: string}
export interface Homework {
  id: string; kind: 'personal' | 'class'; source: 'personal' | 'teacher'; title: string; subject: string; instructions: string;
  dueDate: string; dueTime: string | null; dueStatus: 'overdue' | 'today' | 'tomorrow' | 'upcoming'; classId: string | null; className: string | null;
  done: boolean; doneAt: string | null; submitted: boolean; submittedAt: string | null;
  submission: {received: boolean; text: string; submittedAt: string | null; revision: number};
  feedback: Feedback[]; canMarkDone: boolean; canSubmit: boolean; canReview: boolean; canEdit: boolean;
}
export interface Submission {homeworkId: string; student: Viewer | null; done: boolean; doneAt: string | null; submitted: boolean; submittedAt: string | null; text: string; revision: number; feedback: Feedback[]}
export interface StudyCard {id: string; prompt: string; answer: string}
export interface StudySet {
  id: string; ownerId: string; owner: Viewer | null; classId: string | null; title: string; subject: string; sourceText: string;
  cards: StudyCard[]; published: boolean; version: number; createdAt: string; updatedAt: string;
  access: string; permission: string; canEdit: boolean; canPublish: boolean;
}
export interface PracticeQuestion {id: string; prompt: string; options: string[] | null}
export interface PracticeResultRow {questionId: string; prompt: string; yourAnswer: string; correctAnswer: string; correct: boolean}
export interface ChallengeView {
  id: string; setId: string; set: {id: string; title: string; subject: string; version: number};
  status: 'pending' | 'active' | 'completed' | 'declined' | 'cancelled' | 'expired';
  creator: Viewer; opponent: Viewer; questionCount: number; total: number; questions: PracticeQuestion[];
  createdAt: string; acceptedAt: string | null; completedAt: string | null;
  yourResponse: {correct: number; total: number; scorePercent: number; submittedAt: string; results: PracticeResultRow[]} | null;
  opponentSubmitted: boolean; opponentScore: {correct: number; total: number} | null;
  result: {winnerId: string | null; tied: boolean; scores: Record<string, number | null>} | null;
  notice: string; disclaimer: string;
}
export interface MeetingWindow {days: number[]; start: string; end: string}
export interface Classroom {
  id: string; campus: string; title: string; subject: string; period: string; term: string; teacher: {id: string; displayName: string};
  schedule: MeetingWindow[]; timeZone: string; archived: boolean; createdAt: string; code?: string; codeEnabled?: boolean;
  membershipStatus?: 'pending' | 'approved' | 'removed'; pendingCount?: number; approvedCount?: number;
}
export interface ClassPost {
  id: string; classId: string; kind: 'announcement' | 'discussion'; title: string; body: string;
  author: {id: string; displayName: string; role: string}; isOwn: boolean; canDelete: boolean; reportedByMe: boolean; createdAt: string;
}
export interface ScheduleEvent {classId: string; title: string; subject: string; period: string; teacher: {id: string; displayName: string} | null; start: string; end: string; day: string; timeZone: string; status: 'now' | 'upcoming' | 'ended'}
export interface ScheduleData {asOf: string; timeZone: string; date: string; now: ScheduleEvent | null; next: ScheduleEvent | null; today: ScheduleEvent[]}
export interface PeerSummary {id: string; displayName: string; since?: string; unreadCount?: number}
export interface ChatMessage {id: string; fromMe: boolean; body: string; createdAt: string; readAt: string | null}

export const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** Load several independent endpoints; a failure in one never blanks the others. */
export async function settle<T extends Record<string, Promise<unknown>>>(calls: T): Promise<{[K in keyof T]: Awaited<T[K]> | null} & {errors: string[]}> {
  const keys = Object.keys(calls) as (keyof T)[];
  const results = await Promise.allSettled(keys.map((k) => calls[k]));
  const out = {errors: [] as string[]} as {[K in keyof T]: Awaited<T[K]> | null} & {errors: string[]};
  results.forEach((r, i) => {
    const key = keys[i];
    if (r.status === 'fulfilled') (out as Record<keyof T, unknown>)[key] = r.value;
    else { (out as Record<keyof T, unknown>)[key] = null; out.errors.push(errorText(r.reason, 'Something could not be loaded.')); }
  });
  return out;
}
