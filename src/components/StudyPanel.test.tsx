import {render,screen,fireEvent,cleanup} from '@testing-library/react';
import {describe,it,expect,vi,afterEach} from 'vitest';
import {StudyPanel} from './StudyPanel';
import {createStudyData} from '../data';
import {extractConcepts} from '../engine';
const data=createStudyData();data.documents=[{id:'doc',name:'Science',kind:'text',subjectId:'general',createdAt:1,warnings:[],pages:[{id:'page',documentId:'doc',number:1,label:'Section 1',text:'Evaporation is the change of liquid water into water vapor. Condensation is the change of water vapor into liquid water.'}]}];data.concepts=extractConcepts(data.documents[0]);
it('uses actual uploaded concepts for a real flashcard interaction',()=>{const reviewed=vi.fn();render(<StudyPanel data={data} documentId="doc" mode="flashcards" onAnswer={vi.fn()} onCardReviewed={reviewed} onSession={vi.fn()} onOpenSource={vi.fn()}/>);expect(screen.getByText(/Made from your notes/)).toBeInTheDocument();fireEvent.click(screen.getByRole('button',{name:'Reveal answer'}));expect(screen.getByRole('button',{name:'Learned'})).toBeInTheDocument();fireEvent.click(screen.getByRole('button',{name:'Learned'}));expect(reviewed).toHaveBeenCalledOnce();});

afterEach(cleanup);
it('explains notes-based study mode in plain words',()=>{render(<StudyPanel data={data} documentId="doc" mode="flashcards" onAnswer={vi.fn()} onCardReviewed={vi.fn()} onSession={vi.fn()} onOpenSource={vi.fn()}/>);expect(screen.getByText('Made from your notes')).toBeInTheDocument();expect(screen.queryByText(/Lightweight|extractive/i)).not.toBeInTheDocument();});
