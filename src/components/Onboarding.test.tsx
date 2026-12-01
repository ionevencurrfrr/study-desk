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

it('can keep a default profile and personalize later',()=>{const done=vi.fn();render(<Onboarding initial={createStudyData().profile} onDone={done}/>);fireEvent.click(screen.getByRole('button',{name:'Personalize later'}));expect(done).toHaveBeenCalledWith(expect.objectContaining({onboarded:true,studyMinutes:15}));});
