import type { LearningProfile, StudyDocument, StudyData, Subject } from '../../types';

export const profile: LearningProfile = {
  grade: '10',
  subjects: ['Biology'],
  challenges: ['long readings'],
  preferences: ['short explanations'],
  explanation: 'simple',
  questionFormats: ['multiple-choice', 'true-false', 'fill-blank', 'matching', 'short-answer'],
  studyMinutes: 20,
  goals: 'Understand photosynthesis',
  language: 'en',
  hintsFirst: true,
  repeat: 'normal',
  onboarded: true,
};

export const subject: Subject = { id: 'sub-bio', name: 'Biology', color: '#315be8' };

export const bioDoc: StudyDocument = {
  id: 'doc-bio',
  name: 'Biology Notes',
  kind: 'pdf',
  subjectId: 'sub-bio',
  createdAt: 1_700_000_000_000,
  warnings: [],
  pages: [
    {
      id: 'bio-p1',
      documentId: 'doc-bio',
      number: 1,
      label: 'PDF page 1',
      text:
        'Photosynthesis is the process by which green plants convert light energy into chemical energy. ' +
        'Chlorophyll is the green pigment that absorbs light. ' +
        'The overall equation is 6CO2 + 6H2O = C6H12O6 + 6O2.',
    },
    {
      id: 'bio-p2',
      documentId: 'doc-bio',
      number: 2,
      label: 'PDF page 2',
      text:
        'The light-dependent reactions occur in the thylakoid membrane. ' +
        'They produce ATP and NADPH. ' +
        'The Calvin cycle fixes carbon dioxide into glucose in the stroma.',
    },
    {
      id: 'bio-p3',
      documentId: 'doc-bio',
      number: 3,
      label: 'PDF page 3',
      text:
        'Jan Ingenhousz discovered that plants release oxygen in 1779. ' +
        'He published his findings in the same year. ' +
        'The source also notes that 1779 was a year of experiments.',
    },
  ],
};

export const litDoc: StudyDocument = {
  id: 'doc-lit',
  name: 'The Lighthouse',
  kind: 'docx',
  subjectId: 'sub-eng',
  createdAt: 1_700_000_100_000,
  warnings: [],
  pages: [
    {
      id: 'lit-p1',
      documentId: 'doc-lit',
      number: 1,
      label: 'Section 1',
      text:
        'Chapter 1: The Lighthouse\n' +
        'Mara arrived at the lighthouse before dawn. ' +
        'The keeper, Mr. Vale, said the lamp had failed. ' +
        'Mara climbed the stairs and repaired the brass valve.',
    },
    {
      id: 'lit-p2',
      documentId: 'doc-lit',
      number: 2,
      label: 'Section 2',
      text:
        'Chapter 1: The Lighthouse\n' +
        'By noon the lamp burned again. ' +
        'Mara wrote a letter to her sister. ' +
        'The storm passed over the bay.',
    },
    {
      id: 'lit-p3',
      documentId: 'doc-lit',
      number: 3,
      label: 'Section 3',
      text:
        'Chapter 2: The Storm\n' +
        'A gale struck the coast that night. ' +
        'Mr. Vale asked Mara to stay. ' +
        'She refused and rowed toward the harbor.',
    },
  ],
};

export const studyData: StudyData = {
  schemaVersion: 1,
  profile,
  subjects: [subject, { id: 'sub-eng', name: 'English', color: '#7a8f6a' }],
  documents: [bioDoc, litDoc],
  concepts: [],
  progress: {},
  sessions: [],
  tests: [],
  cardsReviewed: 0,
};
