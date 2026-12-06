import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen,fireEvent,waitFor} from '@testing-library/react';
vi.mock('./api',()=>({api:vi.fn(),setCsrfToken:vi.fn()}));
import {api} from './api';
import {StudyNeedsSetup,StudyNeedsCard} from './StudyNeeds';
afterEach(()=>{cleanup();vi.clearAllMocks();});
const options={subjects:['Math','Science','English','History','Languages','Something else'],difficulties:['Knowing where to start','Remembering things','Understanding ideas','Using what I learned','Staying focused','Not sure yet'],starts:['Short steps','Real examples','Practice questions','Flashcards','Talking it through','Let me explore']};
const notice='Private to you. Teachers, parents and school staff cannot see these choices. They are preferences, not a diagnosis.';

it('walks the three optional questions, keeps choices on Back, clears on Skip and saves through the API',async()=>{
  vi.mocked(api).mockImplementation(async(path,body,method)=>{if(method==='PUT')return {item:{...(body as object),updatedAt:'x'}} as never;return {item:null,options,notice} as never;});
  const done=vi.fn();
  render(<StudyNeedsSetup onDone={done} onCancel={()=>{}}/>);
  expect(await screen.findByRole('button',{name:/Math/})).toBeTruthy();
  expect(screen.getByRole('heading',{name:'What subjects would you like help with?'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/Math/}));
  fireEvent.click(screen.getByRole('button',{name:/Science/}));
  expect(screen.getByRole('button',{name:/Math/}).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button',{name:/Continue/}));
  expect(screen.getByRole('heading',{name:'What makes studying difficult?'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/Staying focused/}));
  fireEvent.click(screen.getByRole('button',{name:/Back/}));
  expect(screen.getByRole('button',{name:/Science/}).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button',{name:/Continue/}));
  expect(screen.getByRole('button',{name:/Staying focused/}).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button',{name:'Skip this question'}));
  expect(screen.getByRole('heading',{name:'What helps things click?'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/Flashcards/}));
  fireEvent.click(screen.getByRole('button',{name:/Finish setup/}));
  await waitFor(()=>expect(done).toHaveBeenCalled());
  expect(api).toHaveBeenCalledWith('/me/study-needs',{subjects:['Math','Science'],difficulties:[],starts:['Flashcards'],status:'completed'},'PUT');
  expect(screen.getByText(/not a diagnosis/)).toBeTruthy();
});

it('the Today card appears only before setup and Not now records a skip',async()=>{
  vi.mocked(api).mockImplementation(async(_p,_b,method)=>method==='PUT'?{item:{status:'skipped'}} as never:{item:null,options,notice} as never);
  const start=vi.fn();
  render(<StudyNeedsCard onStart={start}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Start setup'}));
  expect(start).toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Not now'}));
  await waitFor(()=>expect(screen.queryByRole('button',{name:'Start setup'})).toBeNull());
  expect(api).toHaveBeenCalledWith('/me/study-needs',{status:'skipped'},'PUT');
});

it('the card stays hidden once a student has answered',async()=>{
  vi.mocked(api).mockResolvedValue({item:{subjects:['Math'],difficulties:[],starts:[],status:'completed',updatedAt:'x'},options,notice} as never);
  const {container}=render(<StudyNeedsCard onStart={()=>{}}/>);
  await waitFor(()=>expect(api).toHaveBeenCalled());
  expect(container.textContent).toBe('');
});
