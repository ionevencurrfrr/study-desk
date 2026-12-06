import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen,fireEvent,waitFor} from '@testing-library/react';
vi.mock('./api',()=>({api:vi.fn(),setCsrfToken:vi.fn()}));
import {api} from './api';
import {StudyLibrary} from './StudyLibrary';
import {PracticeQuiz} from './PracticeQuiz';
import {HeadToHead} from './HeadToHead';
afterEach(()=>{cleanup();vi.clearAllMocks();});
const user={id:'s1',username:'sam',displayName:'Sam',role:'student' as const,campus:'rdhs' as const,verified:true,leaderboardOptIn:false};
const set=(o:object)=>({id:'a',ownerId:'s1',owner:{displayName:'Sam'},classId:null,title:'Spanish food',subject:'Languages',cards:[{id:'1',prompt:'el pan',answer:'bread'}],access:'owner',published:false,updatedAt:'2026-12-01',...o});

it('library searches, filters by subject, shows source/audience and opens the mode chooser',async()=>{
  vi.mocked(api).mockResolvedValue({items:[set({}),set({id:'b',ownerId:'t',owner:{displayName:'Ms. Rivera'},title:'Cell transport',subject:'Biology',access:'class',updatedAt:'2026-12-05'})]} as never);
  const nav=vi.fn();
  render(<StudyLibrary user={user} onNavigate={nav}/>);
  expect(await screen.findByText('CONTINUE STUDYING')).toBeTruthy();
  expect(screen.getByRole('heading',{level:2,name:'Cell transport'})).toBeTruthy();
  expect(screen.getAllByText(/From Ms. Rivera · class/).length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button',{name:'Languages'}));
  expect(screen.queryByRole('button',{name:/Cell transport · Biology/})).toBeNull();
  expect(screen.getByRole('button',{name:/Spanish food/})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'All'}));
  fireEvent.change(screen.getByLabelText('Search study sets'),{target:{value:'zzz'}});
  expect(screen.getByText('No study sets match that search.')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Search study sets'),{target:{value:'span'}});
  fireEvent.click(screen.getByRole('button',{name:/Spanish food/}));
  expect(screen.getByRole('dialog',{name:/How do you want to study Spanish food/})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/Practice quiz/}));
  expect(nav).toHaveBeenCalledWith('quiz',{setId:'a'});
  fireEvent.click(screen.getByRole('button',{name:/Friend challenge/}));
  expect(nav).toHaveBeenCalledWith('challenges',{setId:'a'});
  fireEvent.keyDown(window,{key:'Escape'});
  await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
});

it('parents and unverified students get no challenge option in the chooser',async()=>{
  vi.mocked(api).mockResolvedValue({items:[set({})]} as never);
  render(<StudyLibrary user={{...user,verified:false}} onNavigate={()=>{}} focus={{setId:'a'}}/>);
  expect(await screen.findByRole('dialog')).toBeTruthy();
  expect(screen.queryByRole('button',{name:/Friend challenge/})).toBeNull();
});

it('practice quiz checks one question at a time, records hints, finishes with an honest recap and a review round',async()=>{
  vi.mocked(api).mockImplementation(async(path,body)=>{
    if(path==='/sets/a/practice')return {item:{attemptId:'att',title:'Spanish food',total:2,questions:[{id:'q1',prompt:'el pan',options:['bread','water']},{id:'q2',prompt:'el agua',options:null}],disclaimer:'Practice only, not a grade.'}} as never;
    if(path==='/practice/att/hint')return {item:{hint:'Starts with “w” · 1 word'}} as never;
    if(path==='/practice/att/check'){const b=body as {questionId:string;answer:string};return {item:b.questionId==='q1'?{questionId:'q1',yourAnswer:b.answer,correctAnswer:'bread',correct:b.answer==='bread'}:{questionId:'q2',yourAnswer:b.answer,correctAnswer:'water',correct:false}} as never;}
    if(path==='/practice/att/submit')return {item:{score:{correct:1,total:2,percent:50},results:[{questionId:'q1',prompt:'el pan',yourAnswer:'bread',correctAnswer:'bread',correct:true},{questionId:'q2',prompt:'el agua',yourAnswer:'juice',correctAnswer:'water',correct:false}],hintsUsed:1,disclaimer:'Practice only, not a grade.'}} as never;
    throw new Error('unexpected '+path);
  });
  render(<PracticeQuiz user={user} onNavigate={()=>{}} focus={{setId:'a'}}/>);
  expect(await screen.findByRole('heading',{name:'el pan'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Check answer'}));
  expect(screen.getByRole('alert').textContent).toMatch(/Choose or type an answer first/);
  fireEvent.click(screen.getByRole('radio',{name:'bread'}));
  fireEvent.click(screen.getByRole('button',{name:'Check answer'}));
  expect(await screen.findByText(/Correct\./)).toBeTruthy();
  expect(screen.getByRole('radio',{name:'water'})).toBeDisabled();
  fireEvent.click(screen.getByRole('button',{name:/Next question/}));
  expect(await screen.findByRole('heading',{name:'el agua'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/Hint/}));
  expect(await screen.findByText(/Starts with “w”/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Your answer'),{target:{value:'juice'}});
  fireEvent.click(screen.getByRole('button',{name:'Check answer'}));
  expect(await screen.findByText(/Not quite/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'See recap'}));
  expect(await screen.findByRole('heading',{name:'1 of 2 right.'})).toBeTruthy();
  expect(screen.getByText(/Hints used: 1/)).toBeTruthy();
  expect(api).toHaveBeenCalledWith('/practice/att/submit',{answers:{q1:'bread',q2:'juice'}});
  fireEvent.click(screen.getByRole('button',{name:'Review missed (1)'}));
  expect(screen.getByText(/REVIEW ROUND · 1 of 1 · not saved/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Show answer'}));
  fireEvent.click(screen.getByRole('button',{name:'I remembered it'}));
  expect(screen.getByText(/You remembered 1 of 1 on review/)).toBeTruthy();
});

const ch=(o:object)=>({id:'c1',setId:'a',set:{id:'a',title:'Cell transport',subject:'Biology',version:1},status:'pending',creator:{id:'p',displayName:'Alex'},opponent:user,questionCount:1,total:1,questions:[{id:'q1',prompt:'Osmosis',options:['water','energy']}],createdAt:'',acceptedAt:null,completedAt:null,yourResponse:null,opponentSubmitted:false,opponentScore:null,result:null,notice:'',disclaimer:'Practice, not a grade.',...o});
it('head-to-head accepts an invitation, submits one turn and keeps the opponent score hidden until both finish',async()=>{
  let current=ch({});
  vi.mocked(api).mockImplementation(async(path,body)=>{
    if(path==='/challenges?box=all')return {items:[current]} as never;
    if(path==='/peers')return {items:[{id:'p',displayName:'Alex'}]} as never;
    if(path==='/sets')return {items:[set({})]} as never;
    if(path==='/challenges/c1')return {item:current} as never;
    if(path==='/challenges/c1/accept'){current=ch({status:'active'});return {item:current} as never;}
    if(path==='/challenges/c1/answers'){expect(body).toEqual({answers:{q1:'water'}});current=ch({status:'active',yourResponse:{correct:1,total:1,scorePercent:100,submittedAt:'',results:[]}});return {item:current} as never;}
    throw new Error(path);
  });
  render(<HeadToHead user={user} onNavigate={()=>{}} focus={{challengeId:'c1'}}/>);
  expect(await screen.findByRole('heading',{name:'You vs Alex'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Accept challenge'}));
  expect(await screen.findByRole('group',{name:/Osmosis/})).toBeTruthy();
  expect(screen.getByRole('button',{name:'Submit my answers'})).toBeDisabled();
  fireEvent.click(screen.getByRole('radio',{name:'water'}));
  fireEvent.click(screen.getByRole('button',{name:'Submit my answers'}));
  expect(await screen.findByText(/score stays hidden until they finish/)).toBeTruthy();
});

it('a completed challenge shows only aggregate scores for the opponent',async()=>{
  const done=ch({status:'completed',yourResponse:{correct:1,total:1,scorePercent:100,submittedAt:'',results:[{questionId:'q1',prompt:'Osmosis',yourAnswer:'water',correctAnswer:'water',correct:true}]},opponentScore:{correct:0,total:1},result:{winnerId:'s1',tied:false,scores:{}}});
  vi.mocked(api).mockImplementation(async(path)=>path==='/challenges/c1'?{item:done} as never:{items:[done]} as never);
  render(<HeadToHead user={user} onNavigate={()=>{}} focus={{challengeId:'c1'}}/>);
  expect(await screen.findByText('You came out ahead this time.')).toBeTruthy();
  expect(screen.getByText('0/1')).toBeTruthy();
  expect(screen.getByText(/individual mistakes stay private/)).toBeTruthy();
});
