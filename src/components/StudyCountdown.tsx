import {useEffect,useRef,useState} from 'react';import {Timer} from 'lucide-react';
const lengths=[1,5,10,15,20,30,45,60];
export function StudyCountdown({initialMinutes,paused:controlledPaused,onPauseChange}:{initialMinutes:number;paused?:boolean;onPauseChange?:(paused:boolean)=>void}){
 const [minutes,setMinutes]=useState(lengths.includes(initialMinutes)?initialMinutes:15),[localPaused,setLocalPaused]=useState(false),[remaining,setRemaining]=useState((lengths.includes(initialMinutes)?initialMinutes:15)*60000),[restart,setRestart]=useState(0);
 const paused=controlledPaused??localPaused;const left=useRef(remaining);const deadline=useRef(Date.now()+remaining);
 const pause=(value:boolean)=>{setLocalPaused(value);onPauseChange?.(value);};
 useEffect(()=>{
  if(paused){left.current=Math.max(0,deadline.current-Date.now());setRemaining(left.current);return;}
  deadline.current=Date.now()+left.current;
  const timer=setInterval(()=>{left.current=Math.max(0,deadline.current-Date.now());setRemaining(left.current);if(left.current===0)clearInterval(timer);},250);
  return()=>clearInterval(timer);
 },[paused,restart]);
 const reset=(value:number)=>{const ms=value*60000;setMinutes(value);left.current=ms;deadline.current=Date.now()+ms;setRemaining(ms);setRestart(n=>n+1);};
 const seconds=Math.ceil(remaining/1000);const time=`${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')}`;
 return <section className="study-countdown" aria-label="Study countdown"><div className="countdown-heading"><span><Timer size={19} aria-hidden="true"/>Study countdown</span><output role="timer" aria-label="Time remaining" aria-live="off">{time}</output></div><div className="countdown-controls"><label htmlFor="study-timer-length">Time limit</label><select id="study-timer-length" value={minutes} onChange={e=>reset(Number(e.target.value))}>{lengths.map(m=><option key={m} value={m}>{m} {m===1?'minute':'minutes'}</option>)}</select><button type="button" className="secondary" disabled={remaining===0} onClick={()=>pause(!paused)}>{paused?'Resume countdown':'Pause countdown'}</button><button type="button" className="quiet" onClick={()=>reset(minutes)}>Restart countdown</button></div>{remaining===0?<div className="countdown-finished" role="status"><strong>Time’s up! ⏰</strong><p>Your answers are still here. Take a break, finish for your recap, or keep going.</p><button type="button" className="secondary" onClick={()=>{reset(5);pause(false);}}>Add 5 minutes</button></div>:<small>{paused?'Countdown paused.':'The countdown keeps going if you switch tabs.'} Restarting it does not erase your answers or reset recorded study time.</small>}</section>;
}
