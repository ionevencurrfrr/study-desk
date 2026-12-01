import type {StudyData,LearningProfile,QuizKind} from './types';
export const TIME_OPTIONS=[5,10,15,20,30,45,60];
export const QUIZ_KINDS:QuizKind[]=['multiple-choice','true-false','fill-blank','matching','short-answer'];
export function createStudyData():StudyData {return {schemaVersion:1,profile:{grade:'',subjects:[],challenges:[],preferences:[],explanation:'simple',questionFormats:['multiple-choice','fill-blank'],studyMinutes:15,goals:'',language:'English',hintsFirst:true,repeat:'normal',onboarded:false},subjects:[],documents:[],concepts:[],progress:{},sessions:[],tests:[],cardsReviewed:0};}
export function validatePreferences(value:unknown):LearningProfile {
 const defaults=createStudyData().profile;
 const p=(value&&typeof value==='object'?value:{}) as Partial<LearningProfile>;
 const list=(v:unknown)=>Array.isArray(v)?v.filter((x):x is string=>typeof x==='string').slice(0,30).map(x=>x.slice(0,100)):[];
 return {...defaults,grade:typeof p.grade==='string'?p.grade.slice(0,30):'',subjects:list(p.subjects),challenges:list(p.challenges),preferences:list(p.preferences),explanation:['simple','balanced','detailed'].includes(p.explanation??'')?p.explanation!:defaults.explanation,questionFormats:list(p.questionFormats).filter((x):x is QuizKind=>QUIZ_KINDS.includes(x as QuizKind)),studyMinutes:TIME_OPTIONS.includes(p.studyMinutes??0)?p.studyMinutes!:15,goals:typeof p.goals==='string'?p.goals.slice(0,600):'',language:typeof p.language==='string'&&p.language.trim()?p.language.slice(0,40):'English',hintsFirst:p.hintsFirst!==false,repeat:['often','normal','less'].includes(p.repeat??'')?p.repeat!:'normal',onboarded:p.onboarded===true};
}
export function downloadText(text:string,name:string,type='application/json') {const url=URL.createObjectURL(new Blob([text],{type}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
export function id():string{return crypto.randomUUID();}
export function minutesLabel(seconds:number):string{return `${Math.floor(seconds/60)}m ${Math.floor(seconds%60)}s`;}
