import {render,screen,fireEvent,cleanup} from '@testing-library/react';
import {it,expect,afterEach} from 'vitest';
import App from './App';
afterEach(cleanup);
it('makes Test recaps available from navigation and the desk',async()=>{render(<App/>);fireEvent.click(await screen.findByRole('button',{name:/guest/i}));fireEvent.click(await screen.findByRole('button',{name:'Skip setup'}));expect(await screen.findByRole('button',{name:'Test recaps'})).toBeInTheDocument();expect(screen.getByRole('button',{name:/Create a test recap/})).toBeInTheDocument();});
it('opens an ephemeral student desk without an account',async()=>{render(<App/>);fireEvent.click(await screen.findByRole('button',{name:/guest/i}));expect(await screen.findByRole('heading',{name:'What grade are you studying?'})).toBeInTheDocument();for(let i=0;i<5;i++)fireEvent.click(screen.getByRole('button',{name:'Skip'}));expect(await screen.findByRole('heading',{name:'Make room for understanding.'})).toBeInTheDocument();expect(screen.getByText(/Guest session/)).toBeInTheDocument();});
