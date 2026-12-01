import {render,screen,fireEvent} from '@testing-library/react';
import {it,expect} from 'vitest';
import App from './App';
it('opens an ephemeral student desk without an account',async()=>{render(<App/>);fireEvent.click(await screen.findByRole('button',{name:/guest/i}));expect(await screen.findByRole('heading',{name:'What grade are you studying?'})).toBeInTheDocument();for(let i=0;i<12;i++)fireEvent.click(screen.getByRole('button',{name:'Skip'}));expect(await screen.findByRole('heading',{name:'Make room for understanding.'})).toBeInTheDocument();expect(screen.getByText(/Guest session/)).toBeInTheDocument();});
