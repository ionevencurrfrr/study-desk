import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen,fireEvent} from '@testing-library/react';
vi.mock('./api',()=>({api:vi.fn(),setCsrfToken:vi.fn()}));
import {api} from './api';
import {StudentToday} from './StudentToday';
import {windowProgress,clockLabel,dueLabel} from './today-time';
afterEach(()=>{cleanup();vi.clearAllMocks();vi.useRealTimers();});
const user={id:'s1',username:'sam',displayName:'Sam',role:'student' as const,campus:'rdhs' as const,verified:true,leaderboardOptIn:false};
const ev=(o:object)=>({classId:'c1',title:'Biology',subject:'Science',period:'Period 2',teacher:{id:'t',displayName:'Ms. Rivera'},start:'09:00',end:'10:00',day:'2026-12-07',timeZone:'America/New_York',status:'now',...o});

it('computes remaining minutes only from configured start/end and the clock',()=>{
  const at=new Date('2026-12-07T14:40:00Z'); // 9:40 New York
  expect(windowProgress('09:00','10:00','America/New_York',at)).toEqual({remaining:20,fraction:40/60});
  expect(clockLabel('13:05')).toBe('1:05 PM');
  expect(dueLabel('today','2026-12-07','15:00')).toBe('Due today · 3:00 PM');
});

it('shows now/next, a pending challenge invite, a class conversation and recent sets from the real routes',async()=>{
  const navigate=vi.fn();
  vi.mocked(api).mockImplementation(async(path)=>{
    if(path==='/schedule')return {item:{asOf:'',timeZone:'America/New_York',date:'2026-12-07',now:ev({}),next:ev({classId:'c2',title:'Math',start:'10:04',end:'11:00',status:'upcoming'}),today:[]}} as never;
    if(String(path).startsWith('/homework'))return {items:[]} as never;
    if(path==='/sets')return {items:[{id:'set1',ownerId:'t',owner:{displayName:'Ms. Rivera'},classId:'c1',title:'Cell transport',subject:'Biology',cards:[{},{}],access:'class',updatedAt:'2026-12-01'}]} as never;
    if(String(path).startsWith('/challenges'))return {items:[{id:'ch1',set:{title:'Cell transport'},creator:{displayName:'Alex'},opponent:user,status:'pending'}]} as never;
    if(path==='/classes')return {items:[{id:'c1',title:'Biology P2',membershipStatus:'approved',archived:false}]} as never;
    if(String(path).startsWith('/classes/c1/posts'))return {items:[{id:'p1',classId:'c1',kind:'discussion',title:'',body:'Can someone explain osmosis?',author:{id:'m',displayName:'Maya',role:'student'},isOwn:false}]} as never;
    return {items:[]} as never;
  });
  render(<StudentToday user={user} onNavigate={navigate}/>);
  expect(await screen.findByRole('heading',{name:'Biology'})).toBeTruthy();
  expect(screen.getByText('SCHEDULED NOW')).toBeTruthy();
  expect(screen.getByText('Math')).toBeTruthy();
  expect(screen.getByRole('progressbar',{name:'Class period progress'})).toBeTruthy();
  expect(screen.getByRole('heading',{name:'Alex challenged you.'})).toBeTruthy();
  expect(screen.getByText('Can someone explain osmosis?')).toBeTruthy();
  expect(screen.getByText(/teacher-shared · 2 cards/)).toBeTruthy();
  expect(screen.queryByText(/an A day/)).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:/View challenge/}));
  expect(navigate).toHaveBeenCalledWith('challenges',{challengeId:'ch1'});
  fireEvent.click(screen.getByRole('button',{name:/Join the conversation/}));
  expect(navigate).toHaveBeenCalledWith('classroom',{classId:'c1'});
  fireEvent.click(screen.getByRole('button',{name:/^Study$/}));
  expect(navigate).toHaveBeenCalledWith('library',{setId:'set1'});
});

it('a new student without approved classes gets a truthful empty day, not invented times',async()=>{
  vi.mocked(api).mockImplementation(async(path)=>{if(path==='/schedule')throw new Error('This action needs an approved account');return {items:[]} as never;});
  render(<StudentToday user={{...user,verified:false}} onNavigate={()=>{}}/>);
  expect(await screen.findByRole('heading',{name:'No class times yet.'})).toBeTruthy();
  expect(screen.getByText('No open class assignments right now.')).toBeTruthy();
  expect(screen.getByText(/Join a class with your teacher’s code/)).toBeTruthy();
  expect(screen.queryByText('UP NEXT')).toBeNull();
});
