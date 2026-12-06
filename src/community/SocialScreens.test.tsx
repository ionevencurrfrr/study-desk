import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen,fireEvent,waitFor} from '@testing-library/react';
vi.mock('./api',()=>({api:vi.fn(),setCsrfToken:vi.fn()}));
import {api} from './api';
import {MessagesScreen} from './MessagesScreen';
import {ClassroomScreen} from './ClassroomScreen';
afterEach(()=>{cleanup();vi.clearAllMocks();});
const user={id:'s1',username:'sam',displayName:'Sam',role:'student' as const,campus:'rdhs' as const,verified:true,leaderboardOptIn:false};

it('messages: inbox of friends, real send, per-thread drafts and read receipts only from server data',async()=>{
  vi.mocked(api).mockImplementation(async(path,body)=>{
    if(path==='/peers')return {items:[{id:'p1',displayName:'Alex',unreadCount:1},{id:'p2',displayName:'Jordan',unreadCount:0}]} as never;
    if(path==='/messages/p1?limit=50')return {items:[{id:'m1',fromMe:false,body:'<b>hi</b>',createdAt:'2026-12-01T10:00:00Z',readAt:null}]} as never;
    if(path==='/messages/p2?limit=50')return {items:[]} as never;
    if(path==='/messages/p1/read')return {item:{updated:1}} as never;
    if(path==='/messages/p1')return {item:{id:'m2',fromMe:true,body:(body as {body:string}).body,createdAt:'2026-12-01T10:01:00Z',readAt:null}} as never;
    throw new Error(path);
  });
  render(<MessagesScreen user={user} onNavigate={()=>{}}/>);
  fireEvent.click(await screen.findByRole('button',{name:/Alex/}));
  expect(await screen.findByText('<b>hi</b>')).toBeTruthy();
  await waitFor(()=>expect(api).toHaveBeenCalledWith('/messages/p1/read',{}));
  fireEvent.change(screen.getByLabelText('Write a message'),{target:{value:'draft for Alex'}});
  fireEvent.click(screen.getByRole('button',{name:'Back'}));
  fireEvent.click(screen.getByRole('button',{name:/Jordan/}));
  expect(await screen.findByText('No messages yet. Say hi.')).toBeTruthy();
  expect((screen.getByLabelText('Write a message') as HTMLTextAreaElement).value).toBe('');
  fireEvent.click(screen.getByRole('button',{name:'Back'}));
  fireEvent.click(screen.getByRole('button',{name:/Alex/}));
  await screen.findByText('<b>hi</b>');
  expect((screen.getByLabelText('Write a message') as HTMLTextAreaElement).value).toBe('draft for Alex');
  fireEvent.click(screen.getByRole('button',{name:'Send message'}));
  expect(await screen.findByText('draft for Alex')).toBeTruthy();
  expect(api).toHaveBeenCalledWith('/messages/p1',{body:'draft for Alex'});
  expect(document.body.textContent).not.toMatch(/typing|online|delivered/i);
});

it('messages: a revoked connection shows no composer',async()=>{
  vi.mocked(api).mockImplementation(async(path)=>{if(path==='/peers')return {items:[]} as never;throw new Error('You can only message accepted friends.');});
  render(<MessagesScreen user={user} onNavigate={()=>{}} focus={{peerId:'gone'}}/>);
  expect(await screen.findByText(/Messaging needs a current accepted friendship/)).toBeTruthy();
  expect(screen.queryByLabelText('Write a message')).toBeNull();
});

const room=(o:object)=>({id:'c1',campus:'rdhs',title:'Biology',subject:'Science',period:'Period 2',term:'2026',teacher:{id:'t1',displayName:'Ms. Rivera'},schedule:[],timeZone:'America/New_York',archived:false,createdAt:'',membershipStatus:'approved',...o});
it('classroom: approved student sees Feed/Assigned/Study from real routes and can post a discussion',async()=>{
  vi.mocked(api).mockImplementation(async(path,body)=>{
    if(path==='/classes')return {items:[room({})]} as never;
    if(path==='/classes/c1/posts?limit=50')return {items:[{id:'p',classId:'c1',kind:'announcement',title:'Quiz Friday',body:'Practice the set',author:{id:'t1',displayName:'Ms. Rivera',role:'teacher'},createdAt:'2026-12-01'}]} as never;
    if(String(path).startsWith('/homework'))return {items:[{id:'h',kind:'class',classId:'c1',title:'Review guide',instructions:'Summarize',dueDate:'2026-12-09',dueTime:null,dueStatus:'upcoming',done:false,submitted:true,submission:{received:true},feedback:[]}]} as never;
    if(path==='/sets')return {items:[{id:'s',classId:'c1',published:true,title:'Cell transport',subject:'Biology',cards:[1,2]}]} as never;
    if(path==='/classes/c1/posts'){expect(body).toEqual({kind:'discussion',body:'How does osmosis work?'});return {item:{}} as never;}
    throw new Error(path);
  });
  const nav=vi.fn();
  render(<ClassroomScreen user={user} onNavigate={nav} focus={{classId:'c1'}}/>);
  expect(await screen.findByRole('heading',{name:'Quiz Friday'})).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Ask or answer a class question'),{target:{value:'How does osmosis work?'}});
  fireEvent.click(screen.getByRole('button',{name:'Post to class'}));
  await waitFor(()=>expect(api).toHaveBeenCalledWith('/classes/c1/posts',{kind:'discussion',body:'How does osmosis work?'}));
  fireEvent.click(screen.getByRole('tab',{name:'Assigned'}));
  expect(screen.getByText('Submission received · awaiting teacher review')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab',{name:'Study'}));
  fireEvent.click(screen.getByRole('button',{name:'Study'}));
  expect(nav).toHaveBeenCalledWith('library',{setId:'s'});
});

it('classroom: a pending member sees no feed, assignments, materials or composer and nothing is fetched',async()=>{
  vi.mocked(api).mockImplementation(async(path)=>{if(path==='/classes')return {items:[room({membershipStatus:'pending'})]} as never;throw new Error('should not fetch '+path);});
  render(<ClassroomScreen user={user} onNavigate={()=>{}} focus={{classId:'c1'}}/>);
  expect(await screen.findByText(/Waiting for your teacher to approve you/)).toBeTruthy();
  expect(screen.queryByRole('tab')).toBeNull();
  expect(screen.queryByLabelText('Ask or answer a class question')).toBeNull();
  expect(api).toHaveBeenCalledTimes(1);
});
