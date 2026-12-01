import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { describe,it,expect,vi,afterEach } from 'vitest';
afterEach(cleanup);
import { Onboarding } from './Onboarding';
import { createStudyData } from '../data';
describe('one-question onboarding',()=>{
 it('shows one question at a time, allows skipping and never asks for identifying information',()=>{
  const done=vi.fn();render(<Onboarding initial={createStudyData().profile} onDone={done}/>);
  expect(screen.getByRole('heading',{name:'What grade are you studying?'})).toBeInTheDocument();
  expect(screen.queryByLabelText(/real name|school name|address|diagnosis/i)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Skip'}));
  expect(screen.queryByRole('heading',{name:'What grade are you studying?'})).not.toBeInTheDocument();
  expect(screen.getByRole('heading',{name:'What subjects are on your desk?'})).toBeInTheDocument();
 });
});

it('can keep a default profile and personalize later',()=>{const done=vi.fn();render(<Onboarding initial={createStudyData().profile} onDone={done}/>);fireEvent.click(screen.getByRole('button',{name:'Skip setup'}));expect(done).toHaveBeenCalledWith(expect.objectContaining({onboarded:true,studyMinutes:15}));});

it('finishes in five questions and keeps key details plus existing extra choices',()=>{const done=vi.fn();const initial={...createStudyData().profile,language:'Spanish',goals:'Understand science',repeat:'often' as const,hintsFirst:false,questionFormats:['matching' as const],explanation:'detailed' as const};render(<Onboarding initial={initial} onDone={done}/>);expect(screen.getByRole('progressbar',{name:'Onboarding progress'})).toHaveAttribute('max','5');fireEvent.click(screen.getByRole('button',{name:'Grade 10'}));fireEvent.click(screen.getByRole('button',{name:'Continue'}));fireEvent.click(screen.getByRole('button',{name:'Science'}));fireEvent.click(screen.getByRole('button',{name:'Continue'}));fireEvent.click(screen.getByRole('button',{name:'Remembering new words'}));fireEvent.click(screen.getByRole('button',{name:'Continue'}));fireEvent.click(screen.getByRole('button',{name:'Short steps'}));fireEvent.click(screen.getByRole('button',{name:'Continue'}));fireEvent.click(screen.getByRole('button',{name:'15 minutes'}));expect(screen.getByRole('button',{name:'Open my study desk'})).toBeInTheDocument();fireEvent.click(screen.getByRole('button',{name:'Open my study desk'}));expect(done).toHaveBeenCalledWith(expect.objectContaining({grade:'10',subjects:['Science'],challenges:['Remembering vocabulary'],preferences:['Short steps'],studyMinutes:15,onboarded:true,language:'Spanish',goals:'Understand science',repeat:'often',hintsFirst:false,questionFormats:['matching'],explanation:'detailed'}));});
