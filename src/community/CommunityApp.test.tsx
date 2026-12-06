import {afterEach,expect,it,vi} from 'vitest';import {cleanup,render,screen,fireEvent,waitFor} from '@testing-library/react';import {CommunityApp} from './CommunityApp';
vi.mock('./api',()=>({api:vi.fn(),setCsrfToken:vi.fn()}));
vi.mock('./NotificationSettings',()=>({NotificationSettings:({user}:{user:{id:string}})=><section aria-label="Notification settings"><h2>Notifications</h2><p>Notification account: {user.id}</p></section>}));
import {api} from './api';afterEach(()=>{cleanup();vi.clearAllMocks();});
const member={id:'s',username:'fixture',displayName:'Learner',role:'student',campus:'rdhs',verified:true,leaderboardOptIn:false};
it('updates account preferences through the API without widening roles',async()=>{vi.mocked(api).mockImplementation(async(path,body)=>{if(path==='/config')return {registrationOpen:true} as never;if(path==='/me')return {item:{...member,...body as object}} as never;return {user:member,csrfToken:'fixture'} as never;});render(<CommunityApp panels={{}}/>);fireEvent.click(await screen.findByRole('button',{name:'My account'}));expect(screen.getByRole('heading',{name:'Notifications'})).toBeTruthy();expect(screen.getByText('Notification account: s')).toBeTruthy();fireEvent.change(screen.getByLabelText('Display name'),{target:{value:'Study friend'}});fireEvent.click(screen.getByRole('button',{name:'Save preferences'}));await waitFor(()=>expect(api).toHaveBeenCalledWith('/me',{displayName:'Study friend',leaderboardOptIn:false},'PATCH'));});
it('does not pretend a static-only host is a working shared community',async()=>{vi.mocked(api).mockRejectedValue(new Error('The community server is not available.'));render(<CommunityApp panels={{}}/>);expect(await screen.findByText('The community server is not available.')).toBeTruthy();expect(screen.getByRole('link',{name:'Open private study desk'})).toHaveAttribute('href','/local');expect(screen.queryByText('Your classes are ready')).toBeNull();});
it('opens the entrance, then the actual sign-in form, when backend is reachable and no session exists',async()=>{vi.mocked(api).mockImplementation(async(path)=>path==='/config'?{registrationOpen:true}:{user:null,csrfToken:null} as never);render(<CommunityApp panels={{}}/>);expect(await screen.findByRole('heading',{name:'How are you joining?'})).toBeTruthy();fireEvent.click(screen.getByRole('button',{name:'Sign in'}));expect(await screen.findByLabelText('Username')).toBeTruthy();expect(screen.getByRole('button',{name:/^Sign in$/})).toBeTruthy();});
it('lands a student on the approved Today screen wired to real assignment data',async()=>{const hw={id:'h1',kind:'class',source:'teacher',title:'Cell transport practice quiz',subject:'Biology',instructions:'',dueDate:'2026-12-08',dueTime:null,dueStatus:'tomorrow',classId:'c1',className:'Biology P2',done:false,doneAt:null,submitted:false,submittedAt:null,submission:{received:false,text:'',submittedAt:null,revision:0},feedback:[],canMarkDone:true,canSubmit:true,canReview:false,canEdit:false};vi.mocked(api).mockImplementation(async(path)=>{if(path==='/config')return {registrationOpen:true} as never;if(path==='/auth/me')return {user:member,csrfToken:'fixture'} as never;if(String(path).startsWith('/homework'))return {items:[hw]} as never;if(path==='/schedule')throw new Error('forbidden');return {items:[]} as never;});render(<CommunityApp panels={{homework:()=><h2>Assignments panel</h2>}}/>);expect(await screen.findByRole('heading',{name:'Your day, together.'})).toBeTruthy();expect(await screen.findByRole('heading',{name:'Cell transport practice quiz'})).toBeTruthy();expect(screen.getByText('Due tomorrow')).toBeTruthy();expect(screen.getByRole('heading',{name:'No class times yet.'})).toBeTruthy();expect(screen.queryByText(/is an A day/)).toBeNull();fireEvent.click(screen.getByRole('button',{name:/Open assignment/}));expect(screen.getByRole('heading',{name:'Assignments panel'})).toBeTruthy();});

it('adds a compact Extra help entry to the student and teacher home without replacing the three study links',async()=>{
  vi.mocked(api).mockImplementation(async(path)=>path==='/config'?{registrationOpen:true}:{user:member,csrfToken:'fixture'} as never);
  const {container,unmount}=render(<CommunityApp panels={{'extra-help':()=><h2>Extra help panel</h2>}}/>);
  await screen.findByRole('heading',{name:'Your day, together.'});
  await waitFor(()=>expect(container.querySelector('button.community-extra-help-entry')).toBeTruthy());
  const entry=container.querySelector('button.community-extra-help-entry');
  expect(entry).toBeTruthy();
  expect(entry?.textContent).toContain('Extra help');
  expect(entry?.textContent).toContain('planning, not attendance');
  fireEvent.click(entry as HTMLButtonElement);
  expect(screen.getByRole('heading',{name:'Extra help panel'})).toBeTruthy();
  unmount();

  vi.mocked(api).mockImplementation(async(path)=>path==='/config'?{registrationOpen:true}:{user:{...member,id:'t',username:'teacherfixture',displayName:'Teacher',role:'teacher'},csrfToken:'fixture'} as never);
  const teacherView=render(<CommunityApp panels={{'extra-help':()=><h2>Teacher extra help panel</h2>}}/>);
  await screen.findByText(/Hey, Teacher/);
  const teacherEntry=teacherView.container.querySelector('button.community-extra-help-entry');
  expect(teacherEntry?.textContent).toContain('Publish sessions');
  fireEvent.click(teacherEntry as HTMLButtonElement);
  expect(screen.getByRole('heading',{name:'Teacher extra help panel'})).toBeTruthy();
});

it('does not put Extra help on a parent home',async()=>{
  vi.mocked(api).mockImplementation(async(path)=>path==='/config'?{registrationOpen:true}:{user:{...member,id:'p',username:'parentfixture',displayName:'Parent',role:'parent'},csrfToken:'fixture'} as never);
  const {container}=render(<CommunityApp panels={{}}/>);
  await screen.findByText(/Hey, Parent/);
  expect(container.querySelector('button.community-extra-help-entry')).toBeNull();
  expect(screen.queryByRole('button',{name:'Extra help'})).toBeNull();
});
