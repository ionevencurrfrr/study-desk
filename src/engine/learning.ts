import type {BookChapter,Concept,ConceptProgress,LearningProfile,StudyData,StudyDocument,TutorReply} from '../types';
import {contentTokens,splitSentences,truncateWords,collapseWhitespace} from './text';
const DAY=86400000;
export function updateProgress(previous:ConceptProgress|undefined,concept:Concept,correct:boolean,now:number,repeat:LearningProfile['repeat']):ConceptProgress {
 const p=previous??{conceptId:concept.id,attempts:0,correct:0,streak:0,difficulty:.4,dueAt:now,lastSeen:0};
 const streak=correct?p.streak+1:0;const multiplier=repeat==='often'?.55:repeat==='less'?1.5:1;
 const interval=correct?DAY*[0,1,3,7,14,30][Math.min(streak,5)]:5*60000;
 return {...p,conceptId:concept.id,attempts:p.attempts+1,correct:p.correct+(correct?1:0),streak,difficulty:Math.max(.1,Math.min(1,p.difficulty+(correct?.12:-.18))),dueAt:now+Math.round(interval*multiplier),lastSeen:now,...(!correct?{lastMistake:'Needs another recall attempt'}:{})};
}
export function selectConcepts(concepts:Concept[],progress:Record<string,ConceptProgress>,limit:number,now:number):Concept[]{
 const score=(c:Concept)=>{const p=progress[c.id];return (p?(p.dueAt<=now?4:0)+(1-p.correct/Math.max(1,p.attempts))*4:3)+Math.min(1,Math.max(0,c.importance/10));};
 return [...concepts].sort((a,b)=>score(b)-score(a)||(progress[a.id]?.lastSeen??0)-(progress[b.id]?.lastSeen??0)||a.id.localeCompare(b.id)).slice(0,Math.max(0,Math.floor(limit)));
}
export function createCramPlan(concepts:Concept[],progress:Record<string,ConceptProgress>,remainingSeconds:number,now:number):{conceptId:string;seconds:number;reason:string}[]{
 if(!Number.isFinite(remainingSeconds)||remainingSeconds<25)return [];
 const available=Math.floor(remainingSeconds)-15;const n=Math.min(concepts.length,15,Math.max(1,Math.floor(available/90)));const selected=selectConcepts(concepts,progress,n,now);const seconds=Math.min(180,Math.floor(available/Math.max(1,selected.length)));
 return selected.map(c=>({conceptId:c.id,seconds,reason:!progress[c.id]?'New key idea':progress[c.id].streak===0?'Revisit a tricky idea':progress[c.id].dueAt<=now?'Spaced review due':'Quick understanding check'}));
}
export function getStudyStats(data:StudyData){
 const ps=Object.values(data.progress);const attempted=ps.reduce((n,p)=>n+p.attempts,0);const correct=ps.reduce((n,p)=>n+p.correct,0);return {attempted,correct,accuracy:attempted?Math.round(correct/attempted*100):0,mastered:ps.filter(p=>p.attempts>=3&&p.streak>=2&&p.correct/p.attempts>=.8).length,needsPractice:ps.filter(p=>p.attempts>0&&(p.streak<2||p.correct/p.attempts<.8)).length,studySeconds:data.sessions.reduce((n,s)=>n+Math.max(0,s.seconds),0)};
}
export function explainConcept(c:Concept,profile:LearningProfile,action:'simple'|'repeat'|'example'|'memorize'|'hint'|'confused'='repeat'):TutorReply {
 const budget=action==='simple'||action==='confused'?35:profile.explanation==='detailed'?110:profile.explanation==='balanced'?70:45;
 const definition=truncateWords(c.definition,budget);let text=`${c.title}\n\nFrom your material: ${definition}`;
 if(action==='simple')text=`One idea to focus on: ${c.title}.\n\n${definition}\n\nCover this text and say the idea in your own words.`;
 if(action==='confused'){const parts=c.definition.split(/;|—|\s(?:because|which means|for example)\s/i).filter(Boolean).slice(0,3);text=`Let's slow it down. Focus on ${c.title}.\n\n${parts.map((p,i)=>`${i+1}. ${truncateWords(p,30)}`).join('\n')}\n\nWhich part would you like to check in the source?`;}
 if(action==='hint')text=`Think about these words from the material: ${c.keywords.slice(0,3).join(', ')||c.title}. Start with what ${c.title} means, then add one detail.`;
 if(action==='memorize'){const keys=c.keywords.slice(0,5);text=`Memory cue (a generated study aid, not a source claim): ${keys.map(x=>x[0]?.toUpperCase()).join(' · ')}\n${keys.join(' → ')}\n\n1. Read: ${definition}\n2. Cover it and recall the idea.\n3. Check the source, then try again after another question.`;}
 if(action==='example'){const ex=splitSentences(c.excerpt+' '+c.definition).find(s=>/\b(for example|such as|e\.g\.)\b/i.test(s));text=ex?`An example in your material:\n\n${truncateWords(ex,80)}`:`This excerpt does not contain a worked example. I won't invent one and call it your notes.\n\nUse this starting point: ${definition}\n\nTry describing a real situation where this idea could apply, then check it with your source or teacher.`;}
 return {text,sourcePageIds:[...c.sourcePageIds],mode:'extractive',warning:'Lightweight mode uses source excerpts and study prompts, not generative AI.'};
}
export function answerFromSources(question:string,documents:StudyDocument[],profile:LearningProfile):TutorReply {
 const keys=[...new Set(contentTokens(question))];if(!keys.length)return {text:'Ask about a specific term or idea in your material.',sourcePageIds:[],mode:'extractive'};
 const scored=documents.flatMap(d=>d.pages.flatMap(p=>splitSentences(p.text).map(text=>({text,page:p.id,score:keys.filter(k=>contentTokens(text).includes(k)).length})))).filter(r=>r.score>0).sort((a,b)=>b.score-a.score);
 const top=scored[0];if(!top||top.score<Math.min(2,keys.length))return {text:"I couldn't find enough support for that question in the uploaded material. Try the exact term used in your notes, add a source, or ask your teacher.",sourcePageIds:[],mode:'extractive',warning:'No supported answer found.'};
 const picks=scored.filter(r=>r.score>=Math.max(1,top.score-1)).slice(0,profile.explanation==='detailed'?3:2);
 return {text:`Here is the closest evidence in your material:\n\n${picks.map(r=>truncateWords(r.text,80)).join('\n\n')}\n\nThis is a source lookup, not an AI explanation.`,sourcePageIds:[...new Set(picks.map(r=>r.page))],mode:'extractive'};
}
export function buildBookChapters(document:StudyDocument):BookChapter[]{
 const blocks:{title:string;text:string;sourcePageIds:string[]}[]=[];let current={title:'Provided material',text:'',sourcePageIds:[] as string[]};
 for(const p of document.pages){for(const line of p.text.split(/\r?\n/)){if(/^\s*(chapter|part|act|section)\s+(?:\d+|[IVXLC]+|one|two|three|four|five)\b/i.test(line)&&line.length<120){if(current.text.trim())blocks.push(current);current={title:line.trim(),text:'',sourcePageIds:[]};}else current.text+=line+'\n';if(!current.sourcePageIds.includes(p.id))current.sourcePageIds.push(p.id);}}
 if(current.text.trim())blocks.push(current);
 return blocks.slice(0,100).map(b=>{const sentences=splitSentences(b.text);const frequencies=new Map<string,number>();for(const w of contentTokens(b.text))frequencies.set(w,(frequencies.get(w)??0)+1);
 const themes=[...frequencies].filter(([,n])=>n>=2).sort((a,b)=>b[1]-a[1]).slice(0,5).map(([w])=>w);
 const ignored=new Set(['The','This','That','There','These','Those','Chapter','Part','Section','When','Then','After','Before','Water','Evaporation','Condensation','It','He','She','They','We','For','In','On','A','An']);
 const names=[...new Set(b.text.match(/\b[A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?\b/g)??[])].filter(n=>!ignored.has(n)&&b.text.split(n).length>2).slice(0,8);
 const characters=names.map(name=>({name,evidence:truncateWords(sentences.find(s=>s.includes(name))??'',50)}));
 const events=sentences.filter(s=>/\b(\d{3,4}|then|after|before|arriv\w*|leav\w*|left|discover\w*|decid\w*|record\w*|chang\w*)\b/i.test(s)).slice(0,4).map(s=>truncateWords(s,45));
 return {title:b.title,sourcePageIds:b.sourcePageIds,summary:sentences.slice(0,3).map(s=>truncateWords(s,45)),characters,themes,events,questions:[`What is the main idea of ${b.title}?`,`Which detail from the material supports your explanation?`,...(characters[0]?[`What does the text actually say about ${characters[0].name}? Separate evidence from inference.`]:[]),...(themes[0]?[`Why might “${themes[0]}” recur in this section? Support your answer with the text.`]:[])]};});
}
