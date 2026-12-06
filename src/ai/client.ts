import type {WebWorkerMLCEngine} from '@mlc-ai/web-llm';
import {modelIntegrity,modelFilesURL} from './assets';
import {buildStudyMessages,checkStudyRequest,cleanStudyReply} from './safety';
export async function checkAIAvailability():Promise<{supported:boolean;reason:string}>{
 if(typeof navigator==='undefined'||!navigator.gpu)return {supported:false,reason:'This browser cannot run the free AI on this device. Your other study tools still work.'};
 try{const adapter=await navigator.gpu.requestAdapter();if(!adapter)return {supported:false,reason:'This device does not offer the graphics support the AI needs. Try a supported, up-to-date browser.'};if(adapter.limits.maxStorageBufferBindingSize<128*1024*1024)return {supported:false,reason:'This device does not have enough graphics memory for the AI.'};return {supported:true,reason:''};}catch{return {supported:false,reason:'This browser could not start the AI. Your notes and practice tools still work.'};}
}
export class LocalStudyAI {
 private worker:Worker|null=null;private engine:WebWorkerMLCEngine|null=null;private generation=0;private rejectPending:((error:Error)=>void)|null=null;private busy=false;
 get ready(){return this.engine!==null;}
 async load(onProgress:(text:string,fraction:number)=>void):Promise<void>{
  this.dispose();const epoch=this.generation;const support=await checkAIAvailability();if(!support.supported)throw new Error(support.reason);if(epoch!==this.generation)throw new Error('AI setup cancelled.');
  const {CreateWebWorkerMLCEngine}=await import('@mlc-ai/web-llm');if(epoch!==this.generation)throw new Error('AI setup cancelled.');
  const base=new URL(`${import.meta.env.BASE_URL}models/study-helper/`,location.origin).href;
  this.worker=new Worker(new URL('./worker.ts',import.meta.url),{type:'module'});
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
   const engine=await Promise.race([CreateWebWorkerMLCEngine(this.worker,'study-helper-v1',{logLevel:'ERROR',initProgressCallback:r=>{if(epoch===this.generation)onProgress(r.text,Math.max(0,Math.min(1,r.progress)));},appConfig:{cacheBackend:'cache',model_list:[{model_id:'study-helper-v1',model:modelFilesURL,model_lib:base+'model.wasm',integrity:modelIntegrity,overrides:{context_window_size:2048,max_history_size:1}}]} }),new Promise<never>((_,reject)=>{this.rejectPending=reject;timer=setTimeout(()=>{this.dispose();reject(new Error('AI setup took too long. Try again on a supported device with a stable connection.'));},240000);})]);
   if(epoch!==this.generation)throw new Error('AI setup cancelled.');this.engine=engine;onProgress('AI ready on this device',1);
  }catch(error){if(epoch===this.generation)this.dispose();throw error;}finally{if(timer)clearTimeout(timer);this.rejectPending=null;}
 }
 async ask(question:string,notes:string,language='English'):Promise<string>{
  const blocked=checkStudyRequest(question);if(blocked)return blocked;
  const engine=this.engine;if(!engine)throw new Error('Turn on the free AI first.');if(this.busy)throw new Error('Please wait for the current answer.');this.busy=true;const epoch=this.generation;let timer:ReturnType<typeof setTimeout>|undefined;
  try{
   await engine.resetChat();
   const output=await Promise.race([engine.chat.completions.create({messages:buildStudyMessages(question,notes,language),temperature:.2,max_tokens:96,extra_body:{enable_thinking:false},stream:false}),new Promise<never>((_,reject)=>{this.rejectPending=reject;timer=setTimeout(()=>{this.dispose();reject(new Error('This device is taking too long. Try a shorter question, or use the notes tools.'));},120000);})]);
   if(epoch!==this.generation)throw new Error('Answer cancelled.');
   const answer=cleanStudyReply(output.choices[0]?.message.content??'');await engine.resetChat();return answer;
  }finally{if(timer)clearTimeout(timer);this.rejectPending=null;this.busy=false;}
 }
 dispose(){this.generation++;this.worker?.terminate();this.worker=null;this.engine=null;this.busy=false;const reject=this.rejectPending;this.rejectPending=null;reject?.(new Error('AI stopped.'));}
}
