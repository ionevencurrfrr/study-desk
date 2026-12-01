export interface RecapQuestion {id:string;prompt:string;answer:string;checked:boolean;options:string[]}
export interface TestRecap {id:string;title:string;subject:string;memory:string;notes:string[];questions:RecapQuestion[];createdAt:number}
export function buildRecap(memory:string,title:string,subject:string):TestRecap{
 if(!memory.trim())throw new Error('Type what you remember first.');
 if(memory.length>20000)throw new Error('Keep each recap under 20,000 characters.');
 if(!title.trim()||title.length>120||subject.length>80)throw new Error('Add a short test title and subject.');
 const questions:RecapQuestion[]=[];const notes:string[]=[];let current:RecapQuestion|undefined;
 const lines=memory.replace(/([.!?])\s+(?=(?:What|Why|How|When|Where|Who|Which|Name|Explain|Solve)\b)/g,'$1\n').split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
 for(const line of lines){
  const answer=line.match(/^(?:Answer\s*:|The answer was\s+)\s*(.*)$/i);
  if(answer&&current){current.answer+=(current.answer?'\n':'')+answer[1];continue;}
  if(/^[A-H][).]\s+/.test(line)&&current&&current.options.length<8){current.options.push(line);continue;}
  const isQuestion=/^(?:Q(?:uestion)?\s*:|\d+[).]\s+|(?:What|Why|How|When|Where|Who|Which|Explain|Solve|Calculate|Find|Name|Describe|Compare|Define|List|Identify)\b)/i.test(line)||line.includes('?')||/\b(?:a|the) question (?:about|on|asking)\b/i.test(line);
  if(isQuestion){
   const parts=line.replace(/^(?:Q(?:uestion)?\s*:\s*|\d+[).]\s+)/i,'').split(/\s+(?:Answer\s*:\s*|The answer was\s+)/i);
   current={id:crypto.randomUUID(),prompt:parts[0].trim(),answer:parts.slice(1).join(' Answer: ').trim(),checked:false,options:[]};
   if(current.prompt)questions.push(current);
  }else {notes.push(line);current=undefined;}
 }
 const unique:RecapQuestion[]=[];const normalize=(s:string)=>s.trim().replace(/\s+/g,' ');
 for(const q of questions){
  const same=unique.filter(x=>normalize(x.prompt)===normalize(q.prompt));
  if(same.some(x=>normalize(x.answer)===normalize(q.answer)&&JSON.stringify(x.options)===JSON.stringify(q.options)))continue;
  if(same.length)notes.push('Different answers or choices were remembered for this question. Check both: '+q.prompt);
  unique.push(q);
 }
 if(unique.length>60||notes.length>200)throw new Error('Split this into smaller recaps: up to 60 questions and 200 notes each.');
 if(unique.some(q=>q.prompt.length>2000||q.answer.length>2000||q.options.some(o=>o.length>500))||notes.some(n=>n.length>2000))throw new Error('Split long paragraphs into shorter lines before generating.');
 return {id:crypto.randomUUID(),title:title.trim(),subject:subject.trim(),memory,notes,questions:unique,createdAt:Date.now()};
}
export function compareRecapAnswer(q:RecapQuestion,answer:string):'match'|'different'|'unscored'{
 if(!q.checked||!q.answer.trim())return 'unscored';
 const normalize=(s:string)=>s.normalize('NFKC').trim().toLocaleLowerCase().replace(/\s+/g,' ');
 return normalize(q.answer)===normalize(answer)?'match':'different';
}
export function recapToText(r:TestRecap):string{return `${r.title}\n${r.subject}\nStudent-made recap — not an official test. Remembered wording and answers may be wrong.\n\n${r.notes.map(n=>'Note: '+n).join('\n')}\n\n${r.questions.map((q,i)=>`${i+1}. ${q.prompt}\n${q.options.join('\n')}\nAnswer: ${q.answer||'Not remembered'}\n${q.checked?'Checked by the student with their notes':'Not checked'}`).join('\n\n')}\n\nOriginal memory:\n${r.memory}`;}
