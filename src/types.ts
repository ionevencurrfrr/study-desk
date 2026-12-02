import type {DailyCheckIn} from './checkins';
import type {TestRecap} from './recaps';
export type QuizKind = 'multiple-choice'|'true-false'|'fill-blank'|'matching'|'short-answer';
export interface LearningProfile { grade: string; subjects: string[]; challenges: string[]; preferences: string[]; explanation: 'simple'|'balanced'|'detailed'; questionFormats: QuizKind[]; studyMinutes: number; goals: string; language: string; hintsFirst: boolean; repeat: 'often'|'normal'|'less'; onboarded: boolean; }
export interface Subject { id: string; name: string; color: string; }
export interface SourcePage { id: string; documentId: string; number: number; label: string; text: string; confidence?: number; }
export interface StudyDocument { id: string; name: string; kind: 'pdf'|'image'|'docx'|'pptx'|'text'; subjectId: string; pages: SourcePage[]; createdAt: number; warnings: string[]; }
export interface Concept { id: string; documentId: string; subjectId: string; title: string; definition: string; excerpt: string; keywords: string[]; sourcePageIds: string[]; kind: 'definition'|'fact'|'formula'|'date'; importance: number; }
export interface ConceptProgress { conceptId: string; attempts: number; correct: number; streak: number; difficulty: number; dueAt: number; lastSeen: number; lastMistake?: string; }
export interface Question { id: string; conceptId: string; type: QuizKind; prompt: string; answer: string; acceptedAnswers?:string[]; options?: string[]; pairs?: {left:string;right:string;acceptedAnswers?:string[]}[]; explanation: string; sourcePageIds: string[]; }
export interface AnswerResult { correct: boolean; score: number; feedback: string; expected: string; method: 'exact'|'keyword'|'matching'|'self'; }
export interface StudySession { id: string; mode: string; subjectId?: string; startedAt: number; endedAt: number; seconds: number; attempted: number; correct: number; conceptIds: string[]; }
export interface UpcomingTest { id: string; title: string; subjectId: string; date: string; }
export interface StudyData { checkIns?:DailyCheckIn[]; recaps?:TestRecap[]; schemaVersion:1; profile: LearningProfile; subjects: Subject[]; documents: StudyDocument[]; concepts: Concept[]; progress: Record<string,ConceptProgress>; sessions: StudySession[]; tests: UpcomingTest[]; cardsReviewed: number; }
export interface ExtractionProgress { file: string; stage: string; fraction: number; }
export interface ExtractedFile { name: string; kind: StudyDocument['kind']; pages: {number:number;label:string;text:string;confidence?:number}[]; warnings: string[]; }
export interface BookChapter { title: string; sourcePageIds: string[]; summary: string[]; characters: {name:string;evidence:string}[]; themes: string[]; events: string[]; questions: string[]; }
export interface TutorReply { text: string; sourcePageIds: string[]; mode: 'extractive'|'ai'; warning?: string; }
