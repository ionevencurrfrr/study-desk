import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {AttentionPanel} from './AttentionPanel';
import {api} from './api';
vi.mock('./api',()=>({api:vi.fn()}));
afterEach(()=>{cleanup();vi.resetAllMocks();});
it('shows authorized record details without declaring verified missing work',async()=>{
 vi.mocked(api).mockResolvedValue({item:{notice:'Counts use in-app records only.',overdue:{count:1,notice:'No submission recorded here is not proof of missing schoolwork.',items:[{homeworkId:'synthetic-1',title:'Practice study guide',className:'Demo Biology',childName:'Demo child',dueDate:'2026-12-03'}]},dueTomorrow:{count:0,items:[]}}});
 render(<AttentionPanel/>);
 expect(await screen.findByText('Practice study guide')).toBeInTheDocument();
 expect(screen.getByText(/No submission recorded here is not proof/)).toBeInTheDocument();
 expect(screen.getByText(/Demo child/)).toBeInTheDocument();
 expect(screen.getByRole('heading',{name:'Needs checking (1)'})).toBeInTheDocument();
 expect(api).toHaveBeenCalledWith('/push/attention');
});
it('removes previously displayed details when a fresh permission check fails',async()=>{
 vi.mocked(api).mockResolvedValueOnce({item:{notice:'In-app records',overdue:{count:1,items:[{homeworkId:'demo',title:'Previously authorized work',dueDate:'2026-12-03'}]},dueTomorrow:{count:0,items:[]}}}).mockRejectedValueOnce(new Error('Access changed. Refresh your account.'));
 render(<AttentionPanel/>);
 await screen.findByText('Previously authorized work');
 fireEvent.click(screen.getByRole('button',{name:'Refresh assignment updates'}));
 expect(await screen.findByRole('alert')).toHaveTextContent('Access changed');
 expect(screen.queryByText('Previously authorized work')).not.toBeInTheDocument();
});
