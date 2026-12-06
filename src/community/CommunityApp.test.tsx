import {afterEach,expect,it,vi} from 'vitest';import {cleanup,render,screen,fireEvent,waitFor} from '@testing-library/react';import {CommunityApp} from './CommunityApp';
vi.mock('./api',()=>({api:vi.fn(),setCsrfToken:vi.fn()}));
vi.mock('./NotificationSettings',()=>({NotificationSettings:({user}:{user:{id:string}})=><section aria-label="Notification settings"><h2>Notifications</h2><p>Notification account: {user.id}</p></section>}));
import {api} from './api';afterEach(()=>{cleanup();vi.clearAllMocks();});
const member={id:'s',username:'fixture',displayName:'Learner',role:'student',campus:'rdhs',verified:true,leaderboardOptIn:false};
it('updates account preferences through the API without widening roles',async()=>{vi.mocked(api).mockImplementation(async(path,body)=>{if(path==='/config')return {registrationOpen:true} as never;if(path==='/me')return {item:{...member,...body as object}} as never;return {user:member,csrfToken:'fixture'} as never;});render(<CommunityApp panels={{}}/>);fireEvent.click(await screen.findByRole('button',{name:'My account'}));expect(screen.getByRole('heading',{name:'Notifications'})).toBeTruthy();expect(screen.getByText('Notification account: s')).toBeTruthy();fireEvent.change(screen.getByLabelText('Display name'),{target:{value:'Study friend'}});fireEvent.click(screen.getByRole('button',{name:'Save preferences'}));await waitFor(()=>expect(api).toHaveBeenCalledWith('/me',{displayName:'Study friend',leaderboardOptIn:false},'PATCH'));});
it('does not pretend a static-only host is a working shared community',async()=>{vi.mocked(api).mockRejectedValue(new Error('The community server is not available.'));render(<CommunityApp panels={{}}/>);expect(await screen.findByText('The community server is not available.')).toBeTruthy();expect(screen.getByRole('link',{name:'Open private study desk'})).toHaveAttribute('href','/local');expect(screen.queryByText('Your classes are ready')).toBeNull();});
it('opens the entrance, then the actual sign-in form, when backend is reachable and no session exists',async()=>{vi.mocked(api).mockImplementation(async(path)=>path==='/config'?{registrationOpen:true}:{user:null,csrfToken:null} as never);render(<CommunityApp panels={{}}/>);expect(await screen.findByRole('heading',{name:'How are you joining?'})).toBeTruthy();fireEvent.click(screen.getByRole('button',{name:'Sign in'}));expect(await screen.findByLabelText('Username')).toBeTruthy();expect(screen.getByRole('button',{name:/^Sign in$/})).toBeTruthy();});
it('puts practice first on the student desk and keeps assignments third',async()=>{vi.mocked(api).mockImplementation(async(path)=>path==='/config'?{registrationOpen:true}:{user:member,csrfToken:'fixture'} as never);const {container}=render(<CommunityApp panels={{homework:()=><h2>Assignments panel</h2>}}/>);await screen.findByText(/Hey, Learner/);const links=[...container.querySelectorAll('.community-quick-links button')];expect(links).toHaveLength(3);expect(links[0].textContent).toContain('Practice together');expect(links[1].textContent).toContain('Classes & study buddies');expect(links[2].textContent).toContain('Open assignments');expect(links[2].textContent).toContain('study guides');expect(screen.getByText(/Assignments is where class work, study guides and teacher practice live/)).toBeTruthy();fireEvent.click(links[2]);expect(screen.getByRole('heading',{name:'Assignments panel'})).toBeTruthy();});

it('adds a compact Extra help entry to the student and teacher home without replacing the three study links',async()=>{
  vi.mocked(api).mockImplementation(async(path)=>path==='/config'?{registrationOpen:true}:{user:member,csrfToken:'fixture'} as never);
  const {container,unmount}=render(<CommunityApp panels={{'extra-help':()=><h2>Extra help panel</h2>}}/>);
  await screen.findByText(/Hey, Learner/);
  expect(container.querySelectorAll('.community-quick-links button')).toHaveLength(3);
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
