import type {Concept,StudyDocument,Question,QuizKind} from '../types';import {stableId,seededRank} from './text';
export function parseWordPair(line:string):{term:string;meaning:string}|null{
 const m=/^\s*(?:[-•]\s*)?([^=:\t]+?)\s*(?:=|:|\t|\s+[–—-]\s+)\s*(.+?)\s*$/.exec(line);if(!m)return null;
 const term=m[1].trim(),meaning=m[2].trim();
 if(line.includes(':')&&!line.includes('=')&&line.length>=35&&line.trim().split(/\s+/).length>=6)return null;
 if(!term||term.length>70||meaning.length>240||term.split(/\s+/).length>6||meaning.split(/\s+/).length>16)return null;
 if(!/\p{L}/u.test(term)||!/\p{L}/u.test(meaning)||/[\d=+*^<>→]/.test(term+meaning))return null;
 if(term.length===1&&meaning.length===1)return null;
 if(/^(?:example|note|warning|question|answer|source|chapter|section)$/i.test(term))return null;
 return {term,meaning};
}
export const meaningChoices=(text:string)=>[...new Set([text,...text.split(';')].map(s=>s.trim()).filter(Boolean))];
export function isWordPair(c:Concept):boolean{const p=parseWordPair(c.excerpt);return !!p&&p.term===c.title&&p.meaning===c.definition;}
export function extractWordPairs(doc:StudyDocument):Concept[]{
 const found=new Map<string,Concept>();for(const page of doc.pages){for(const raw of page.text.split(/\r?\n/)){const p=parseWordPair(raw);if(!p)continue;const key=p.term+'\u001f'+p.meaning;const old=found.get(key);if(old){if(!old.sourcePageIds.includes(page.id))old.sourcePageIds.push(page.id);continue;}if(found.size>=500)continue;found.set(key,{id:stableId('vocab',doc.id+'|'+key),documentId:doc.id,subjectId:doc.subjectId,title:p.term,definition:p.meaning,excerpt:raw.trim(),keywords:[p.term,...meaningChoices(p.meaning)].slice(0,6).map(k=>k.slice(0,100)),sourcePageIds:[page.id],kind:'definition',importance:4});}}
 return [...found.values()];
}
export function wordQuestion(c:Concept,pool:Concept[],kind:QuizKind,order:number):Question|null{
 const aliases=meaningChoices(c.definition);const norm=(s:string)=>s.trim().toLowerCase();const wrong=pool.filter(x=>x.id!==c.id&&!meaningChoices(x.definition).some(a=>aliases.some(b=>norm(a)===norm(b))));
 const common={id:stableId('q-word-'+kind,c.id),conceptId:c.id,sourcePageIds:[...c.sourcePageIds],explanation:`Your notes pair “${c.title}” with “${c.definition}”.`};
 if(kind==='true-false'){const falseChoice=order%2===1?wrong[0]:undefined;return {...common,type:'true-false',prompt:`True or false: “${c.title}” means “${falseChoice?.definition??c.definition}”, according to your notes.`,answer:falseChoice?'false':'true'};}
 const typed:Question={...common,type:kind==='fill-blank'?'fill-blank':'short-answer',prompt:kind==='fill-blank'?`Complete the meaning: ${c.title} = _____`:`What does “${c.title}” mean?`,answer:c.definition,acceptedAnswers:aliases};
 if(kind!=='multiple-choice'||!wrong.length)return typed;
 const options=[...new Set([c.definition,...wrong.map(x=>x.definition).slice(0,3)])].sort((a,b)=>seededRank(a,c.id)-seededRank(b,c.id));
 return {...common,type:'multiple-choice',prompt:`What does “${c.title}” mean?`,answer:c.definition,acceptedAnswers:aliases,options};
}
