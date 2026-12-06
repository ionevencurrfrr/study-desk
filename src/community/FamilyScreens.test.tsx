import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen,fireEvent,waitFor} from '@testing-library/react';
vi.mock('./api',()=>({api:vi.fn(),setCsrfToken:vi.fn()}));
import {api} from './api';
import {ParentHome} from './ParentHome';
import {FamilyPractice} from './FamilyPractice';
afterEach(()=>{cleanup();vi.clearAllMocks();});
const parent={id:'p1',username:'pat',displayName:'Pat',role:'parent' as const,campus:'rdhs' as const,verified:true,leaderboardOptIn:false};
const kid=(id:string,name:string)=>({linkId:'l'+id,linkedAt:'',child:{id,displayName:name,username:name,role:'student',campus:'rdhs',verified:true,leaderboardOptIn:false}});
const hw=(o:object)=>({id:'h',childId:'a',title:'Review guide',subject:'Biology',instructions:'',dueDate:'2026-12-09',dueTime:null,dueStatus:'upcoming',className:'Biology',done:false,submitted:false,submittedAt:null,submissionText:'',feedback:[],...o});

it('parent home shows only the selected linked child, replaces everything on switch, and opens a released-set chooser',async()=>{
  vi.mocked(api).mockImplementation(async(path)=>{
    if(path==='/family/children')return {items:[kid('a','Alex'),kid('j','Jordan')]} as never;
    if(path==='/family/links')return {items:[]} as never;
    if(path==='/family/children/a/homework')return {items:[hw({submitted:true})]} as never;
    if(path==='/family/children/j/homework')return {items:[hw({id:'h2',childId:'j',title:'Overdue lab',dueStatus:'overdue'}),hw({id:'h3',childId:'j',title:'Graded guide',feedback:[{id:'f',text:'Great diagram.',teacherName:'Ms. Rivera',createdAt:'2026-12-04'}]})]} as never;
    if(path==='/family/children/a/quiz-sets')return {items:[{id:'s1',title:'Cell transport',subject:'Biology',className:'Biology',cardCount:3,version:1,keysIncluded:true}]} as never;
    if(path==='/family/children/j/quiz-sets')return {items:[]} as never;
    throw new Error(path);
  });
  const nav=vi.fn();
  render(<ParentHome user={parent} onNavigate={nav}/>);
  expect(await screen.findByText('Awaiting teacher review')).toBeTruthy();
  expect(screen.getByText('No teacher feedback on this submission yet.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Choose practice →'}));
  fireEvent.click(await screen.findByRole('button',{name:/Cell transport/}));
  expect(nav).toHaveBeenCalledWith('family-practice',{childId:'a',setId:'s1'});
  fireEvent.change(screen.getByLabelText('Viewing'),{target:{value:'j'}});
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(await screen.findByText('Overdue lab')).toBeTruthy();
  expect(screen.queryByText('Awaiting teacher review')).toBeNull();
  expect(screen.getByText('No submission recorded here')).toBeTruthy();
  expect(screen.getByText('“Great diagram.”')).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/failing|absent|grade:/i);
});

it('pending link shows no child data or study controls',async()=>{
  vi.mocked(api).mockImplementation(async(path)=>path==='/family/children'?{items:[]} as never:{items:[{id:'l',status:'pending',child:null}]} as never);
  render(<ParentHome user={parent} onNavigate={()=>{}}/>);
  expect(await screen.findByText(/waiting for school approval/)).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Choose practice →'})).toBeNull();
  expect(screen.queryByText('Class assignments')).toBeNull();
});

it('oral practice gates reveal/rate/next, replaces a changed rating, recaps real ratings and retries only Practice again',async()=>{
  vi.mocked(api).mockResolvedValue({item:{id:'s1',title:'Cell transport',subject:'Biology',className:'Biology',keyLabel:'Teacher-released answers',notice:'Practice only.',cards:[{id:'1',prompt:'Diffusion',answer:'high to low'},{id:'2',prompt:'Osmosis',answer:'water'},{id:'3',prompt:'Active transport',answer:'uses energy'}]}} as never);
  render(<FamilyPractice user={parent} onNavigate={()=>{}} focus={{childId:'a',setId:'s1'}}/>);
  expect(await screen.findByRole('heading',{name:'Diffusion'})).toBeTruthy();
  expect(screen.queryByText('high to low')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Reveal sample answer'}));
  expect(screen.getByText('high to low')).toBeTruthy();
  expect(screen.getByRole('button',{name:'Next prompt →'})).toBeDisabled();
  fireEvent.click(screen.getByRole('radio',{name:'Practice again'}));
  fireEvent.click(screen.getByRole('radio',{name:'Got it'}));
  fireEvent.click(screen.getByRole('button',{name:'Next prompt →'}));
  fireEvent.click(screen.getByRole('button',{name:'Reveal sample answer'}));
  fireEvent.click(screen.getByRole('radio',{name:'Practice again'}));
  fireEvent.click(screen.getByRole('button',{name:'Next prompt →'}));
  fireEvent.click(screen.getByRole('button',{name:'Reveal sample answer'}));
  fireEvent.click(screen.getByRole('radio',{name:'Got it'}));
  fireEvent.click(screen.getByRole('button',{name:'See recap'}));
  expect(screen.getByText(/2 Got it/)).toBeTruthy();
  expect(screen.getByText(/1 Practice again/)).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/%/);
  fireEvent.click(screen.getByRole('button',{name:'Practice the 1 again'}));
  expect(screen.getByText(/RETRY ROUND 1 · PROMPT 1 OF 1/)).toBeTruthy();
  expect(screen.getByRole('heading',{name:'Osmosis'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Reveal sample answer'}));
  fireEvent.click(screen.getByRole('radio',{name:'Got it'}));
  fireEvent.click(screen.getByRole('button',{name:'See recap'}));
  expect(screen.getByRole('heading',{name:'Every prompt: Got it.'})).toBeTruthy();
  expect(screen.queryByText('To practice again')).toBeNull();
});

it('revoked access shows no practice content',async()=>{
  vi.mocked(api).mockRejectedValue(new Error('This family link is not active.'));
  render(<FamilyPractice user={parent} onNavigate={()=>{}} focus={{childId:'a',setId:'s1'}}/>);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Reveal sample answer'})).toBeNull();
});
