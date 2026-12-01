import {describe,it,expect} from 'vitest';
import {createStudyData} from '../data';
import type {Concept,StudyDocument} from '../types';
import {updateProgress,selectConcepts,createCramPlan,getStudyStats,explainConcept,answerFromSources,buildBookChapters} from './learning';
const c:Concept={id:'c',documentId:'d',subjectId:'s',title:'Evaporation',definition:'Evaporation is the change of liquid water into water vapor.',excerpt:'Evaporation is the change of liquid water into water vapor.',keywords:['liquid','water','vapor'],sourcePageIds:['p'],kind:'definition',importance:8};
const doc:StudyDocument={id:'d',name:'Notes',kind:'text',subjectId:'s',createdAt:0,warnings:[],pages:[{id:'p',documentId:'d',number:1,label:'Section 1',text:'Chapter 1\nEvaporation is the change of liquid water into water vapor. Condensation is the change of water vapor into liquid water.\nChapter 2\nMaya observes the clouds. Maya records the rain.'}]};
describe('adaptive practice',()=>{
 it('brings errors back sooner and lowers difficulty',()=>{const first=updateProgress(undefined,c,false,1000,'often');expect(first.attempts).toBe(1);expect(first.correct).toBe(0);expect(first.dueAt).toBeLessThan(1000+3600000);expect(first.difficulty).toBeLessThan(.5);});
 it('spaces repeated successful recall without inventing success',()=>{let p=updateProgress(undefined,c,true,1000,'normal');p=updateProgress(p,c,true,2000,'normal');const third=updateProgress(p,c,true,3000,'normal');expect(third.streak).toBe(3);expect(third.correct).toBe(3);expect(third.dueAt).toBeGreaterThan(p.dueAt);});
 it('prioritizes a weak due concept over a practiced future concept',()=>{const strong={...c,id:'strong'};const progress={strong:{conceptId:'strong',attempts:5,correct:5,streak:5,difficulty:.8,dueAt:99999999,lastSeen:1000},c:{conceptId:'c',attempts:2,correct:0,streak:0,difficulty:.2,dueAt:0,lastSeen:1000}};expect(selectConcepts([strong,c],progress,1,2000)[0].id).toBe('c');});
 it.each([5,10,15,20,30,45,60])('respects the %s-minute cram budget',min=>{const concepts=Array.from({length:50},(_,i)=>({...c,id:'c'+i}));const p=createCramPlan(concepts,{},min*60,1000);expect(p.reduce((s,x)=>s+x.seconds,0)).toBeLessThanOrEqual(min*60);expect(p.length).toBeGreaterThan(0);});
 it('does not introduce a new concept when no study time remains',()=>expect(createCramPlan([c],{},0,1000)).toEqual([]));
 it('starts all dashboard metrics at zero',()=>expect(getStudyStats(createStudyData())).toEqual({attempted:0,correct:0,accuracy:0,mastered:0,needsPractice:0,studySeconds:0}));
});
describe('honest source-based tools',()=>{
 it('labels fallback responses as extractive with valid source citations',()=>{const r=explainConcept(c,createStudyData().profile);expect(r.mode).toBe('extractive');expect(r.sourcePageIds).toEqual(['p']);expect(r.text).toContain('water');});
 it('does not invent an answer to an unsupported followup',()=>{const r=answerFromSources('Who won the soccer match?',[doc],createStudyData().profile);expect(r.sourcePageIds).toEqual([]);expect(r.text).toMatch(/not|couldn.t|enough/i);});
 it('locates support for an answer in the source',()=>{const r=answerFromSources('What is evaporation?',[doc],createStudyData().profile);expect(r.sourcePageIds).toContain('p');expect(r.text).toContain('water vapor');});
 it('splits chapters and provides evidence rather than invented character traits',()=>{const b=buildBookChapters(doc);expect(b.length).toBe(2);expect(b[1].title).toBe('Chapter 2');expect(b[1].characters.find(x=>x.name==='Maya')?.evidence).toContain('Maya');expect(b[1].summary.join(' ')).not.toContain('brave');});
});
