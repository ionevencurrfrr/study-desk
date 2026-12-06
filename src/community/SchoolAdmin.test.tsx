import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen,fireEvent,waitFor} from '@testing-library/react';
vi.mock('./api',()=>({api:vi.fn(),setCsrfToken:vi.fn()}));
vi.mock('./SchoolPanel',()=>({SchoolPanel:()=><p>Account approvals panel</p>}));
import {api} from './api';
import {SchoolAdmin} from './SchoolAdmin';
import {SchoolAnnouncements} from './SchoolAnnouncements';
import {BrandProvider,BRAND_PRESETS} from '../brand/brand';
afterEach(()=>{cleanup();vi.clearAllMocks();});
const admin={id:'a1',username:'ada',displayName:'Ada',role:'admin' as const,campus:'rdhs' as const,verified:true,leaderboardOptIn:false};
const overview={totals:{classes:2,students:5,teachers:1,assignments:3,publishedSets:1},campuses:[{id:'rdhs',name:'High school',classes:2,students:5}],teachers:[{id:'t',displayName:'Ms. Rivera',classes:2,publishedSets:1,assignments:3}],notice:'Counts describe activity in this app.'};
function mock(policies={peerMessaging:true,headToHead:true,setSharing:true}){
  let current={...policies};const calls:unknown[]=[];
  vi.mocked(api).mockImplementation(async(path,body,method)=>{
    if(path==='/admin/overview')return overview as never;
    if(path==='/admin/policies'&&method==='PUT'){calls.push(body);current={...current,...(body as object)};return {item:current} as never;}
    if(path==='/admin/policies')return {item:current,labels:{peerMessaging:'Peer messaging',headToHead:'Head-to-head practice',setSharing:'Study-set sharing'}} as never;
    if(path==='/admin/announcements'&&body)return {item:{}} as never;
    if(path==='/admin/announcements')return {items:[]} as never;
    if(path==='/admin/history')return {items:[{id:'e',action:'policy_change',createdAt:'2026-12-06T10:00:00Z',actor:{displayName:'Ada'},target:null,detail:{changes:[{label:'Peer messaging',from:true,to:false}],reason:'Pilot'}}]} as never;
    throw new Error(String(path));
  });
  return calls;
}

it('overview uses real counts and the brand-configured heading',async()=>{
  mock();
  render(<BrandProvider brand={BRAND_PRESETS['river-dell']}><SchoolAdmin user={admin} onNavigate={()=>{}}/></BrandProvider>);
  expect(screen.getByRole('heading',{name:'Manage the River Dell community.'})).toBeTruthy();
  expect(await screen.findByText('Students in classes')).toBeTruthy();
  expect(screen.getByText('5')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/^People & permissions.*Approve staff/}));
  expect(screen.getByText('Account approvals panel')).toBeTruthy();
});

it('settings: draft switches, immutable baseline diff, reset, and apply sends only changed keys with the reason',async()=>{
  const calls=mock();
  render(<SchoolAdmin user={admin} onNavigate={()=>{}} focus={{section:'settings'}}/>);
  const sw=await screen.findByRole('switch',{name:'Peer messaging'});
  expect(screen.getByRole('button',{name:'Review changes'})).toBeDisabled();
  fireEvent.click(sw);
  expect(sw.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(screen.getByRole('button',{name:'Reset draft'}));
  expect(screen.getByRole('switch',{name:'Peer messaging'}).getAttribute('aria-checked')).toBe('true');
  fireEvent.click(screen.getByRole('switch',{name:'Head-to-head practice'}));
  fireEvent.click(screen.getByRole('button',{name:'Review changes'}));
  const review=screen.getByLabelText('Review changes');
  expect(review.textContent).toMatch(/Head-to-head practiceOnOff/);
  expect(review.textContent).not.toMatch(/Peer messaging/);
  fireEvent.change(screen.getByLabelText(/Reason/),{target:{value:'Exam week'}});
  fireEvent.click(screen.getByRole('button',{name:'Apply changes'}));
  expect(await screen.findByText(/Settings applied and recorded/)).toBeTruthy();
  expect(calls).toEqual([{headToHead:false,reason:'Exam week'}]);
});

it('history lists recorded admin changes; unapproved admins see no workspace',async()=>{
  mock();
  const v=render(<SchoolAdmin user={admin} onNavigate={()=>{}} focus={{section:'history'}}/>);
  expect(await screen.findByText(/Changed Peer messaging off — “Pilot”/)).toBeTruthy();
  v.unmount();vi.mocked(api).mockClear();
  render(<SchoolAdmin user={{...admin,verified:false}} onNavigate={()=>{}}/>);
  expect(screen.getByText(/needs an approved school administrator/)).toBeTruthy();
  expect(screen.queryByRole('navigation')).toBeNull();
  expect(api).not.toHaveBeenCalled();
});

it('announcements publish through the API and render for audiences via /announcements',async()=>{
  mock();
  render(<SchoolAdmin user={admin} onNavigate={()=>{}} focus={{section:'announcements'}}/>);
  await screen.findByLabelText('Title');
  fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Snow day'}});
  fireEvent.change(screen.getByLabelText('Message'),{target:{value:'Check back at 6am.'}});
  fireEvent.change(screen.getByLabelText('Audience'),{target:{value:'parents'}});
  fireEvent.click(screen.getByRole('button',{name:'Publish announcement'}));
  await waitFor(()=>expect(api).toHaveBeenCalledWith('/admin/announcements',{title:'Snow day',body:'Check back at 6am.',audience:'parents',campus:'all'}));
  cleanup();
  vi.mocked(api).mockResolvedValue({items:[{id:'1',title:'Snow day',body:'Check back at 6am.',createdAt:'2026-12-06'}]} as never);
  render(<SchoolAnnouncements/>);
  expect(await screen.findByText('Snow day')).toBeTruthy();
});
