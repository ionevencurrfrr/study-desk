import {render,screen,fireEvent,cleanup} from '@testing-library/react';
import {afterEach,it,expect,vi} from 'vitest';
import {createStudyData} from '../data';
import {AIStudyHelper} from './AIStudyHelper';
afterEach(cleanup);
it('keeps the useful notes fallback without pretending AI is on',async()=>{const data=createStudyData();data.documents=[{id:'d',name:'Science notes',kind:'text',subjectId:'s',createdAt:1,warnings:[],pages:[{id:'p',documentId:'d',number:1,label:'Page 1',text:'Evaporation is the change of liquid water into water vapor.'}]}];render(<AIStudyHelper data={data} onOpenSource={vi.fn()} onAddNotes={vi.fn()}/>);expect(screen.getByText('AI is off')).toBeInTheDocument();fireEvent.change(screen.getByLabelText('Your question'),{target:{value:'What is evaporation?'}});fireEvent.click(screen.getByRole('button',{name:'Find in my notes'}));expect(await screen.findByText(/Here is what I found in your notes/)).toBeInTheDocument();expect(screen.getByRole('button',{name:/Science notes/})).toBeInTheDocument();});
