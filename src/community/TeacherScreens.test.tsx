import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen,fireEvent,waitFor} from '@testing-library/react';
vi.mock('./api',()=>({api:vi.fn(),setCsrfToken:vi.fn()}));
vi.mock('../import',()=>({extractFiles:vi.fn()}));
import {api} from './api';
import {extractFiles} from '../import';
import {TeacherHome} from './TeacherHome';
import {TeacherCreate} from './TeacherCreate';
import {FeedbackReview} from './FeedbackReview';
import {buildDraft} from './material-draft';
afterEach(()=>{cleanup();vi.clearAllMocks();});
const teacher={id:'t1',username:'rivera',displayName:'Ms. Rivera',role:'teacher' as const,campus:'rdhs' as const,verified:true,leaderboardOptIn:false};
const room={id:'c1',title:'Biology',subject:'Science',period:'Period 2',teacher:{id:'t1',displayName:'Ms. Rivera'},archived:false,approvedCount:2,pendingCount:1,timeZone:'America/New_York'};
const hw=(o:object)=>({id:'h1',kind:'class',classId:'c1',className:'Biology',title:'Review guide',dueDate:'2026-12-09',dueTime:null,dueStatus:'upcoming',canReview:true,feedback:[],...o});
const sub=(o:object)=>({homeworkId:'h1',student:{id:'s1',displayName:'Alex'},done:false,submitted:true,submittedAt:'2026-12-05',text:'Diffusion is <passive>.',revision:1,feedback:[],...o});

it('draft builder keeps slide provenance, skips unclear lines and excludes speaker notes unless chosen',()=>{
  const pages=[{label:'deck.pptx · Slide 2',text:'Cell transport\nOsmosis: diffusion of water\n\nSpeaker notes:\nATP: energy currency'}];
  const off=buildDraft(pages);
  expect(off.cards).toEqual([{prompt:'Osmosis',answer:'diffusion of water',source:'deck.pptx · Slide 2',excerpt:'Osmosis: diffusion of water'}]);
  expect(off.skipped).toBe(1);
  expect(off.notesFound).toBe(true);
  const on=buildDraft(pages,{includeNotes:true});
  expect(on.cards[1]).toMatchObject({prompt:'ATP',source:'deck.pptx · Slide 2 · speaker notes'});
});

it('teacher home counts only received-unreviewed submissions and hides everything for an unverified teacher',async()=>{
  vi.mocked(api).mockImplementation(async(path)=>{
    if(path==='/classes')return {items:[room]} as never;
    if(path==='/homework?view=all')return {items:[hw({})]} as never;
    if(path==='/homework/h1/submissions')return {items:[sub({}),sub({student:{id:'s2',displayName:'Maya'},feedback:[{id:'f'}]}),sub({student:{id:'s3',displayName:'Jo'},submitted:false,done:true})]} as never;
    if(String(path).startsWith('/classes/c1/posts'))return {items:[{id:'p',classId:'c1',kind:'discussion',body:'What is osmosis?',author:{displayName:'Jo',role:'student'}}]} as never;
    throw new Error(path);
  });
  const nav=vi.fn();
  const view=render(<TeacherHome user={teacher} onNavigate={nav}/>);
  expect(await screen.findByText('1 submission to review')).toBeTruthy();
  expect(screen.getByText('What is osmosis?')).toBeTruthy();
  expect(screen.getByText(/2 approved · 1 waiting to join/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/Review submissions/}));
  expect(nav).toHaveBeenCalledWith('review',{homeworkId:'h1'});
  view.unmount();vi.mocked(api).mockClear();
  render(<TeacherHome user={{...teacher,verified:false}} onNavigate={()=>{}}/>);
  expect(screen.getByText(/waiting for approval/)).toBeTruthy();
  expect(screen.queryByText('Your classes')).toBeNull();
  expect(api).not.toHaveBeenCalled();
});

it('material-first: upload → draft with sources → edit resets review → assignment gate → publish set and assignment',async()=>{
  vi.mocked(extractFiles).mockResolvedValue([{name:'deck.pptx',kind:'pptx',pages:[{number:1,label:'Slide 1',text:'Diffusion: high to low\nOsmosis: water across a membrane\nIntro slide'}],warnings:[]}] as never);
  vi.mocked(api).mockImplementation(async(path)=>{
    if(path==='/classes')return {items:[room,{...room,id:'c9',title:'Not mine',teacher:{id:'other',displayName:'X'}}]} as never;
    if(path==='/sets')return {item:{id:'set1'}} as never;
    if(path==='/sets/set1/publish')return {item:{}} as never;
    if(path==='/homework/assignments')return {item:{}} as never;
    throw new Error(path);
  });
  render(<TeacherCreate user={teacher} onNavigate={()=>{}}/>);
  const input=screen.getByLabelText('Upload lesson material');
  fireEvent.change(input,{target:{files:[new File(['x'],'deck.pptx')]}});
  expect(await screen.findByText(/Read 1 page\/slide from 1 file locally/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/Generate with AI/}));
  expect(screen.getByText(/AI generation is not available/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Build draft from my notes'}));
  expect((await screen.findAllByText(/deck.pptx · Slide 1:/,{selector:'strong'})).length).toBe(2);
  expect(screen.getByText(/1 line without a clear term/)).toBeTruthy();
  const cont=screen.getByRole('button',{name:/Continue to assignment/});
  expect(cont).toBeDisabled();
  fireEvent.click(screen.getByLabelText(/I reviewed these terms/));
  expect(cont).not.toBeDisabled();
  fireEvent.change(screen.getByLabelText('Answer 2'),{target:{value:'water through a membrane'}});
  expect(cont).toBeDisabled();
  fireEvent.click(screen.getByLabelText(/I reviewed these terms/));
  fireEvent.click(cont);
  expect(screen.queryByRole('option',{name:/Not mine/})).toBeNull();
  const publish=screen.getByRole('button',{name:'Publish and assign'});
  expect(publish).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Class'),{target:{value:'c1'}});
  fireEvent.change(screen.getByLabelText('Due date'),{target:{value:'2026-12-10'}});
  fireEvent.click(screen.getByLabelText(/I checked the class/));
  fireEvent.change(screen.getByLabelText('Due date'),{target:{value:'2026-12-11'}});
  expect(publish).toBeDisabled();
  fireEvent.click(screen.getByLabelText(/I checked the class/));
  expect(screen.getByText('Due 2026-12-11')).toBeTruthy();
  fireEvent.click(publish);
  expect(await screen.findByText(/Published “deck” to Biology and assigned it, due 2026-12-11/)).toBeTruthy();
  expect(api).toHaveBeenCalledWith('/sets',expect.objectContaining({classId:'c1',cards:[{prompt:'Diffusion',answer:'high to low'},{prompt:'Osmosis',answer:'water through a membrane'}]}));
  expect(api).toHaveBeenCalledWith('/sets/set1/publish',{published:true});
  expect(api).toHaveBeenCalledWith('/homework/assignments',expect.objectContaining({classId:'c1',dueDate:'2026-12-11',title:'deck practice quiz'}));
});

it('feedback review filters received/reviewed, keeps drafts per student and sends real feedback',async()=>{
  let items=[sub({}),sub({student:{id:'s2',displayName:'Maya'}})];
  vi.mocked(api).mockImplementation(async(path,body)=>{
    if(path==='/homework?view=all')return {items:[hw({})]} as never;
    if(path==='/homework/h1/submissions')return {items} as never;
    if(path==='/homework/h1/feedback'){expect(body).toEqual({studentId:'s1',text:'Add a diagram.'});items=[sub({feedback:[{id:'f',text:'Add a diagram.',teacherName:'Ms. Rivera',createdAt:'2026-12-06'}]}),items[1]];return {item:{}} as never;}
    throw new Error(path);
  });
  render(<FeedbackReview user={teacher} onNavigate={()=>{}} focus={{homeworkId:'h1'}}/>);
  fireEvent.click(await screen.findByRole('button',{name:/Alex/}));
  expect(screen.getByText('Diffusion is <passive>.')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Feedback for Alex'),{target:{value:'Add a diagram.'}});
  fireEvent.click(screen.getByRole('button',{name:'Back to list'}));
  fireEvent.click(screen.getByRole('button',{name:/Maya/}));
  expect((screen.getByLabelText('Feedback for Maya') as HTMLTextAreaElement).value).toBe('');
  fireEvent.click(screen.getByRole('button',{name:/Alex/}));
  fireEvent.click(screen.getByRole('button',{name:/what the student sees/}));
  expect(screen.getByText('Teacher feedback: Add a diagram.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Send feedback'}));
  expect(await screen.findByText(/Feedback sent to Alex/)).toBeTruthy();
  await waitFor(()=>expect(screen.getByRole('tab',{name:'Reviewed (1)'})).toBeTruthy());
  expect(screen.getByRole('tab',{name:'Received (1)'})).toBeTruthy();
});
