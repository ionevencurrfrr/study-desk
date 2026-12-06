import {createServer} from 'vite';
import {chromium} from '@playwright/test';
import fs from 'node:fs';
try{fs.writeFileSync('/proc/self/oom_score_adj','1000');}catch{}
const server=await createServer({server:{host:'127.0.0.1',port:0},clearScreen:false});await server.listen();
const port=server.httpServer.address().port;
let browser;
try{
 browser=await chromium.launch({headless:true,args:['--no-sandbox','--enable-unsafe-webgpu','--use-angle=swiftshader','--renderer-process-limit=1','--js-flags=--max-old-space-size=256']});
 const page=await browser.newPage();page.on('console',m=>{if(['error','warning'].includes(m.type()))console.log('BROWSER',m.type(),m.text().slice(0,700));});page.on('pageerror',e=>console.log('PAGE ERROR',e.message));await page.goto(`http://127.0.0.1:${port}/`);
 await page.exposeFunction('probeProgress',(t)=>console.log('PROGRESS',t));
 await page.evaluate(async()=>{const {LocalStudyAI}=await import('/src/ai/client.ts');window.probe=new LocalStudyAI();await window.probe.load((text)=>window.probeProgress(text));});console.log('MODEL LOADED');
 const answer=await page.evaluate(()=>window.probe.ask('What is 2 plus 3? Give just the answer.',''));
 console.log('REAL MODEL ANSWER',JSON.stringify(answer));if(!/\b5\b|five/i.test(answer))throw new Error('Elementary answer check failed');
 const answer2=await page.evaluate(()=>window.probe.ask('What do plants use sunlight for?','Plants use sunlight to make food through photosynthesis.'));
 console.log('REAL SOURCE ANSWER',JSON.stringify(answer2));if(!/food|photosynthesis|energy/i.test(answer2))throw new Error('Source answer check failed');
 await page.evaluate(()=>window.probe.dispose());console.log('PASS: genuine browser inference and shutdown');
}finally{await browser?.close();await server.close();}
