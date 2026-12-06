// @ts-expect-error Vitest runs this test in Node; the app's browser-only tsconfig omits Node types.
import {readFileSync} from 'node:fs';
// @ts-expect-error Vitest runs this test in Node; the app's browser-only tsconfig omits Node types.
import vm from 'node:vm';
import {afterEach,describe,expect,it,vi} from 'vitest';

type Listener=(event:Record<string,unknown>)=>void;

const projectRoot=(globalThis as unknown as {process:{cwd:()=>string}}).process.cwd();
function publicFile(name:string){return `${projectRoot}/public/${name}`;}
function workerSource(){return readFileSync(publicFile('sw.js'),'utf8');}

function loadWorker(){
 const listeners=new Map<string,Listener>();
 const showNotification=vi.fn().mockResolvedValue(undefined);
 const matchAll=vi.fn().mockResolvedValue([]);
 const openWindow=vi.fn().mockResolvedValue(null);
 const self={
  location:{origin:'https://study.example'},
  registration:{showNotification},
  clients:{matchAll,openWindow},
  addEventListener:(type:string,listener:Listener)=>listeners.set(type,listener)
 };
 vm.runInNewContext(workerSource(),{self,URL,Promise,console});
 async function push(payload:unknown,raw?:string){
  let waiting:Promise<unknown>|undefined;
  const data=raw===undefined?{json:()=>payload,text:()=>JSON.stringify(payload)}:{json:()=>{throw new Error('not JSON');},text:()=>raw};
  listeners.get('push')?.({data,waitUntil:(promise:Promise<unknown>)=>{waiting=promise;}});
  await waiting;
  return showNotification.mock.calls.at(-1);
 }
 async function click(notificationData:unknown,clients:unknown[]=[]){
  const close=vi.fn();
  const focus=vi.fn().mockResolvedValue(undefined);
  const navigate=vi.fn().mockResolvedValue(undefined);
  matchAll.mockResolvedValue(clients.map(client=>({focus,navigate,...(client as object)})));
  let waiting:Promise<unknown>|undefined;
  listeners.get('notificationclick')?.({notification:{close,data:notificationData},waitUntil:(promise:Promise<unknown>)=>{waiting=promise;}});
  await waiting;
  return {close,focus,navigate};
 }
 return {listeners,push,click,showNotification,matchAll,openWindow};
}

afterEach(()=>{vi.clearAllMocks();});

it('registers only push and notificationclick handlers, with no fetch, cache or offline work',()=>{
 const worker=loadWorker();
 expect([...worker.listeners.keys()].sort()).toEqual(['notificationclick','push']);
 const source=workerSource();
 expect(source).not.toMatch(/addEventListener\(['"](fetch|install|activate|sync)['"]/);
 expect(source).not.toMatch(/\bcaches\b|indexedDB|localStorage|offline/i);
});

describe('push payloads',()=>{
 it('shows a fixed generic notification and never echoes private payload text',async()=>{
  const worker=loadWorker();
  const call=await worker.push({title:'Algebra worksheet',body:'Page 12, problems 4–9',student:'Ana',url:'/homework?class=1#latest'});
  expect(call?.[0]).toBe('StuddyBuddy');
  expect(call?.[1]).toMatchObject({
   tag:'studdybuddy-reminder',
   icon:'/icons/icon-192.png',
   badge:'/icons/badge-72.png',
   data:{url:'/homework?class=1#latest'}
  });
  const serialized=JSON.stringify(call);
  expect(serialized).not.toContain('Algebra worksheet');
  expect(serialized).not.toContain('Page 12');
  expect(serialized).not.toContain('Ana');
 });
 it('uses only a known generic kind, never a payload body, when building the message',async()=>{
  const worker=loadWorker();
  const call=await worker.push({kind:'homework',title:'Private title',body:'Private body',tag:'student-private-tag'});
  expect(call?.[1].body).toMatch(/homework reminder/i);
  expect(call?.[1].body).not.toContain('Private');
  expect(call?.[1].tag).toBe('studdybuddy-reminder');
 });
 it('shows generic extra-help copy and an opaque tag without private details',async()=>{
  const worker=loadWorker();
  const call=await worker.push({
   kind:'extra-help',
   title:'Private Biology extra help',
   body:'Room 204 with Ms. Teacher. RSVP list attached.',
   tag:'extra-help-0123456789abcdef01234567',
   url:'/'
  });
  expect(call?.[0]).toBe('Extra help update');
  expect(call?.[1].body).toBe('Open StuddyBuddy for details.');
  expect(call?.[1].tag).toBe('extra-help-0123456789abcdef01234567');
  const serialized=JSON.stringify(call);
  expect(serialized).not.toContain('Private Biology');
  expect(serialized).not.toContain('Room 204');
  expect(serialized).not.toContain('RSVP');
 });
 it('never trusts a private or malformed push tag',async()=>{
  const worker=loadWorker();
  const call=await worker.push({kind:'extra-help',tag:'Private Student Name',body:'Private body'});
  expect(call?.[1].tag).toBe('studdybuddy-reminder');
  expect(JSON.stringify(call)).not.toContain('Private Student Name');
 });
 it('falls back to a generic reminder when the push body is missing or malformed',async()=>{
  const worker=loadWorker();
  const call=await worker.push(undefined,'not json at all');
  expect(call?.[1].body).toMatch(/study reminder/i);
  expect(call?.[1].data.url).toBe('/');
 });
});

describe('notificationclick',()=>{
 it('focuses an existing same-origin app window and navigates it to the safe path',async()=>{
  const worker=loadWorker();
  const result=await worker.click({url:'/homework?class=1'},[{url:'https://study.example/local'}]);
  expect(result.close).toHaveBeenCalledTimes(1);
  expect(result.focus).toHaveBeenCalledTimes(1);
  expect(result.navigate).toHaveBeenCalledWith('https://study.example/homework?class=1');
  expect(worker.openWindow).not.toHaveBeenCalled();
 });
 it('opens the installed app when no app window exists',async()=>{
  const worker=loadWorker();
  await worker.click({url:'/homework'},[]);
  expect(worker.openWindow).toHaveBeenCalledWith('https://study.example/homework');
 });
 it('does not navigate an already-correct window',async()=>{
  const worker=loadWorker();
  const result=await worker.click({url:'/homework'},[{url:'https://study.example/homework'}]);
  expect(result.focus).toHaveBeenCalledTimes(1);
  expect(result.navigate).not.toHaveBeenCalled();
 });
 it('sanitizes external, script and malformed click targets to the app root',async()=>{
  const worker=loadWorker();
  for(const url of ['https://evil.example/phish','//evil.example/path','javascript:alert(1)','data:text/html,<script>x</script>',42]){
   worker.openWindow.mockClear();
   await worker.click({url},[]);
   expect(worker.openWindow).toHaveBeenCalledWith('https://study.example/');
  }
 });
 it('keeps same-origin credentials out of the opened address',async()=>{
  const worker=loadWorker();
  await worker.click({url:'https://student:secret@study.example/homework'},[]);
  expect(worker.openWindow).toHaveBeenCalledWith('https://study.example/homework');
 });
 it('ignores another origin client and opens the app instead',async()=>{
  const worker=loadWorker();
  const result=await worker.click({url:'/homework'},[{url:'https://other.example/'}]);
  expect(result.focus).not.toHaveBeenCalled();
  expect(worker.openWindow).toHaveBeenCalledWith('https://study.example/homework');
 });
});

describe('web app manifest',()=>{
 function manifest(){return JSON.parse(readFileSync(publicFile('manifest.webmanifest'),'utf8'));}
 function pngSize(path:string){
 const buffer=readFileSync(publicFile(path.replace(/^\//,'')));
  expect(buffer.subarray(1,4).toString('ascii')).toBe('PNG');
  return {width:buffer.readUInt32BE(16),height:buffer.readUInt32BE(20)};
 }
 it('is a standalone StuddyBuddy app with a root start URL',()=>{
  const data=manifest();
  expect(data.name).toMatch(/StuddyBuddy/);
  expect(data.short_name).toBe('StuddyBuddy');
  expect(data.display).toBe('standalone');
  expect(data.start_url).toBe('/');
  expect(data.scope).toBe('/');
  expect(data.theme_color).toBeTruthy();
  expect(data.background_color).toBeTruthy();
  expect(JSON.stringify(data)).not.toMatch(/district|river dell schools|seal/i);
 });
 it('ships real PNG icons at the declared sizes, including a maskable icon',()=>{
  const icons=manifest().icons;
  expect(icons.length).toBeGreaterThanOrEqual(3);
  for(const icon of icons){
   expect(icon.src).toMatch(/^\/icons\/.+\.png$/);
   const size=icon.sizes.split('x').map(Number);
   expect(pngSize(icon.src)).toEqual({width:size[0],height:size[1]});
  }
  expect(icons.some((icon:{purpose?:string})=>icon.purpose==='maskable')).toBe(true);
  expect(icons).toEqual(expect.arrayContaining([expect.objectContaining({sizes:'192x192'}),expect.objectContaining({sizes:'512x512'})]));
 });
});
