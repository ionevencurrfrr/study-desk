import {useState} from 'react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {CommunityShell} from './CommunityShell';
import type {Viewer} from './api';
afterEach(cleanup);
const student:Viewer={id:'s',username:'studentfixture',displayName:'Study pal',role:'student',campus:'rdhs',verified:true,leaderboardOptIn:false};
const BADGE='River Dell High School Hawks Fly Higher badge';

it('gives a student a Friends path and classroom access without admin or family privileges',()=>{const navigate=vi.fn();render(<CommunityShell user={student} view="home" onNavigate={navigate} onSignOut={()=>{}} onRefresh={()=>{}}><p>Actual child content</p></CommunityShell>);expect(screen.getByText('Actual child content')).toBeTruthy();expect(screen.queryByRole('button',{name:'Study buddies'})).toBeNull();fireEvent.click(screen.getByRole('button',{name:'Friends'}));expect(navigate).toHaveBeenCalledWith('peers');expect(screen.queryByRole('button',{name:'School overview'})).toBeNull();expect(screen.queryByRole('button',{name:'Family'})).toBeNull();expect(screen.getByRole('link',{name:/Private study desk/})).toHaveAttribute('href','/local');});

it('shows Extra help navigation only to students and teachers',()=>{
  const {unmount}=render(<CommunityShell user={student} view="home" onNavigate={()=>{}} onSignOut={()=>{}} onRefresh={()=>{}}><p>Student</p></CommunityShell>);
  expect(screen.getByRole('button',{name:'Extra help'})).toBeTruthy();
  unmount();
  const teacherView=render(<CommunityShell user={{...student,id:'t',role:'teacher'}} view="home" onNavigate={()=>{}} onSignOut={()=>{}} onRefresh={()=>{}}><p>Teacher</p></CommunityShell>);
  expect(screen.getByRole('button',{name:'Extra help'})).toBeTruthy();
  teacherView.unmount();
  const parentView=render(<CommunityShell user={{...student,id:'p',role:'parent'}} view="home" onNavigate={()=>{}} onSignOut={()=>{}} onRefresh={()=>{}}><p>Parent</p></CommunityShell>);
  expect(screen.queryByRole('button',{name:'Extra help'})).toBeNull();
  parentView.unmount();
  render(<CommunityShell user={{...student,id:'a',role:'admin'}} view="home" onNavigate={()=>{}} onSignOut={()=>{}} onRefresh={()=>{}}><p>Admin</p></CommunityShell>);
  expect(screen.queryByRole('button',{name:'Extra help'})).toBeNull();
});

it('adds Weekly plan navigation only for students and teachers',()=>{
  const navigate=vi.fn();
  const {unmount}=render(<CommunityShell user={student} view="home" onNavigate={navigate} onSignOut={()=>{}} onRefresh={()=>{}}><p>Student</p></CommunityShell>);
  fireEvent.click(screen.getByRole('button',{name:'Weekly plan'}));
  expect(navigate).toHaveBeenCalledWith('weekly-plan');
  unmount();
  const teacherView=render(<CommunityShell user={{...student,id:'t',role:'teacher'}} view="home" onNavigate={()=>{}} onSignOut={()=>{}} onRefresh={()=>{}}><p>Teacher</p></CommunityShell>);
  expect(screen.getByRole('button',{name:'Weekly plan'})).toBeTruthy();
  teacherView.unmount();
  const parentView=render(<CommunityShell user={{...student,id:'p',role:'parent'}} view="home" onNavigate={()=>{}} onSignOut={()=>{}} onRefresh={()=>{}}><p>Parent</p></CommunityShell>);
  expect(screen.queryByRole('button',{name:'Weekly plan'})).toBeNull();
  parentView.unmount();
  const adminView=render(<CommunityShell user={{...student,id:'a',role:'admin'}} view="home" onNavigate={()=>{}} onSignOut={()=>{}} onRefresh={()=>{}}><p>Admin</p></CommunityShell>);
  expect(screen.queryByRole('button',{name:'Weekly plan'})).toBeNull();
  adminView.unmount();
});

it('uses the StuddyBuddy badge lockup and calls the main work Assignments',()=>{render(<CommunityShell user={student} view="home" onNavigate={()=>{}} onSignOut={()=>{}} onRefresh={()=>{}}><p>Actual child content</p></CommunityShell>);expect(screen.getByRole('button',{name:'StuddyBuddy · River Dell School District'})).toBeTruthy();expect(screen.getAllByRole('img',{name:BADGE})).toHaveLength(2);expect(document.querySelector('.brand-lockup-word--cream')?.textContent).toBe('Studdy');expect(document.querySelector('.brand-lockup-word--gold')?.textContent).toBe('Buddy');expect(document.querySelector('.community-brand-slogan')?.textContent?.replace(/\s+/g,' ').trim()).toBe('River Dell. Learning together.');expect(screen.getByText('Think clearly. Communicate respectfully. Learn with confidence.')).toBeTruthy();expect(screen.getByRole('button',{name:'Assignments'})).toBeTruthy();expect(screen.queryByRole('button',{name:'Homework'})).toBeNull();expect(screen.getByText(/Independent community — not run or endorsed by River Dell School District/)).toBeTruthy();});

it('exposes family navigation to parent while keeping student messaging out',()=>{render(<CommunityShell user={{...student,role:'parent'}} view="home" onNavigate={()=>{}} onSignOut={()=>{}} onRefresh={()=>{}}><p>Parent content</p></CommunityShell>);expect(screen.getByRole('button',{name:'Family'})).toBeTruthy();expect(screen.queryByRole('button',{name:'Study buddies'})).toBeNull();expect(screen.getByText(/not affiliated/i)).toBeTruthy();});

describe('persistent shell branding',()=>{
  it('renders the full compact badge in the sticky topbar and the sidebar for every role',()=>{
    for(const role of ['student','teacher','parent','admin'] as const){
      const view=render(<CommunityShell user={{...student,role}} view="home" onNavigate={()=>{}} onSignOut={()=>{}} onRefresh={()=>{}}><p>{role} content</p></CommunityShell>);
      expect(screen.getByText(`${role} content`)).toBeTruthy();
      expect(screen.getAllByRole('img',{name:BADGE})).toHaveLength(2);
      expect(screen.getByRole('button',{name:'StuddyBuddy home'})).toBeTruthy();
      expect(screen.getByText('High school')).toBeTruthy();
      view.unmount();
    }
  });

  it('keeps the topbar badge through section navigation and returns home from it',()=>{
    function ShellHarness(){
      const [view,setView]=useState('home');
      return <CommunityShell user={student} view={view} onNavigate={setView} onSignOut={()=>{}} onRefresh={()=>{}}><p>Section: {view}</p></CommunityShell>;
    }
    render(<ShellHarness/>);
    fireEvent.click(screen.getByRole('button',{name:'Assignments'}));
    expect(screen.getByText('Section: homework')).toBeTruthy();
    expect(screen.getByRole('button',{name:'StuddyBuddy home'})).toBeTruthy();
    expect(screen.getAllByRole('img',{name:BADGE})).toHaveLength(2);
    fireEvent.click(screen.getByRole('button',{name:'StuddyBuddy home'}));
    expect(screen.getByText('Section: home')).toBeTruthy();
  });
});
