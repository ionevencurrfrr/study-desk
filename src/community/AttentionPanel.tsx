import {useEffect,useState} from 'react';
import {api} from './api';
interface AttentionItem{homeworkId:string;title:string;dueDate:string;className?:string|null;childName?:string|null;studentName?:string|null;childId?:string|null;studentId?:string|null}
interface AttentionGroup{count:number;notice?:string;items:AttentionItem[]}
interface Attention{notice:string;overdue:AttentionGroup;dueTomorrow:AttentionGroup}
export function AttentionPanel(){
 const [data,setData]=useState<Attention|null>(null),[error,setError]=useState(''),[attempt,setAttempt]=useState(0);
 useEffect(()=>{let alive=true;setData(null);setError('');api<{item:Attention}>('/push/attention').then(result=>{if(alive)setData(result.item);}).catch(reason=>{if(alive)setError(reason instanceof Error?reason.message:'Could not load assignment updates.');});return()=>{alive=false;};},[attempt]);
 return <section className="community-card" aria-labelledby="attention-title"><h2 id="attention-title">Assignment updates</h2>{error?<p role="alert">{error}</p>:!data?<p role="status">Loading your permitted assignment updates…</p>:<><p className="community-muted">{data.notice}</p>{([['Needs checking',data.overdue],['Due tomorrow',data.dueTomorrow]] as const).map(([label,group])=><section key={label}><h3>{label} ({group.count})</h3>{group.notice&&<p className="community-muted">{group.notice}</p>}{group.items.length?<ul>{group.items.map(item=><li key={`${item.homeworkId}:${item.childId??item.studentId??''}`}><strong>{item.title}</strong><p>{[item.childName??item.studentName,item.className,`Due ${item.dueDate}`].filter(Boolean).join(' · ')}</p></li>)}</ul>:<p>No assignments listed here.</p>}</section>)}</>}<button className="secondary" onClick={()=>setAttempt(value=>value+1)}>Refresh assignment updates</button></section>;
}
