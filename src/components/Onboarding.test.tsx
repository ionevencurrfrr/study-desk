import { render, screen, fireEvent } from '@testing-library/react';
import { describe,it,expect,vi } from 'vitest';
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
