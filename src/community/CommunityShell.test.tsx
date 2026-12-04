import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {CommunityShell} from './CommunityShell';
import type {Viewer} from './api';
afterEach(cleanup);
const student:Viewer={id:'s',username:'studentfixture',displayName:'Study pal',role:'student',campus:'rdhs',verified:true,leaderboardOptIn:false};
it('gives a student peer and classroom paths without admin or family privileges',()=>{const navigate=vi.fn();render(<CommunityShell user={student} view="home" onNavigate={navigate} onSignOut={()=>{}} onRefresh={()=>{}}><p>Actual child content</p></CommunityShell>);expect(screen.getByText('Actual child content')).toBeTruthy();fireEvent.click(screen.getByRole('button',{name:'Study buddies'}));expect(navigate).toHaveBeenCalledWith('peers');expect(screen.queryByRole('button',{name:'School overview'})).toBeNull();expect(screen.queryByRole('button',{name:'Family'})).toBeNull();expect(screen.getByRole('link',{name:/Private study desk/})).toHaveAttribute('href','/local');});
it('exposes family navigation to parent while keeping student messaging out',()=>{render(<CommunityShell user={{...student,role:'parent'}} view="home" onNavigate={()=>{}} onSignOut={()=>{}} onRefresh={()=>{}}><p>Parent content</p></CommunityShell>);expect(screen.getByRole('button',{name:'Family'})).toBeTruthy();expect(screen.queryByRole('button',{name:'Study buddies'})).toBeNull();expect(screen.getByText(/not affiliated/i)).toBeTruthy();});
