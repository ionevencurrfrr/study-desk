import {chromium} from '@playwright/test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
const browser=await chromium.launch();
try{
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 const url=new URL('./index.html',import.meta.url).href;
 const capture=async name=>page.screenshot({path:fileURLToPath(new URL('./'+name+'.png',import.meta.url))});
 for(const [name,width,height] of [['phone',390,844],['desktop',1440,960],['narrow',320,740]]){
  await page.setViewportSize({width,height});await page.goto(url);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  assert.equal(await page.locator('.thread-row').count(),2);
  if(name!=='narrow')await capture(name+'-inbox');
  await page.getByRole('button',{name:'Open conversation with Alex'}).click();
  assert.equal(await page.locator('#conversation-panel').isVisible(),true);
  if(name!=='narrow')await capture(name+'-conversation');
  const composer=await page.locator('#composer').boundingBox();const nav=await page.locator('.nav').boundingBox();
  if(width<600)assert.ok(composer.y+composer.height<nav.y,'Composer must remain above navigation');
  await page.getByRole('textbox',{name:'Write a message'}).fill('<b>My unsent demo</b>');await page.getByRole('button',{name:'Send message',exact:true}).click();
  assert.equal(await page.locator('.message.draft').count(),1);assert.match(await page.locator('.message.draft').innerText(),/Not sent/);assert.equal(await page.locator('.message.draft b').count(),0);
  if(width<600)await page.getByRole('button',{name:'Back to conversations'}).click();
  await page.getByRole('button',{name:'Open conversation with Maya'}).click();assert.equal(await page.locator('.message.draft').count(),0);
  if(width<600)await page.getByRole('button',{name:'Back to conversations'}).click();
  await page.getByRole('button',{name:'Open conversation with Alex'}).click();assert.equal(await page.locator('.message.draft').count(),1);
  for(let i=0;i<12;i++){await page.locator('#draft').fill('Example unsent text '+i+' '.repeat(5)+'a longer practice message to test history scrolling.');await page.locator('#send-message').click();}
  await page.waitForFunction(()=>{const e=document.getElementById('history');return e.scrollTop+e.clientHeight>=e.scrollHeight-1;});
  await page.locator('#history').evaluate(e=>e.scrollTop=0);assert.equal(await page.locator('#history').evaluate(e=>e.scrollTop),0);assert.ok(await page.locator('#history').evaluate(e=>e.scrollHeight>e.clientHeight));
  await page.goto(url+'?disconnected=1');await page.getByRole('button',{name:'Open conversation with Alex'}).click();assert.equal(await page.locator('#draft').isDisabled(),true);assert.equal(await page.locator('.message').count(),0);
  await page.goto(url+'?empty=1');assert.equal(await page.locator('.thread-row').count(),0);assert.equal(await page.locator('#conversation-panel').isVisible(),false);
  console.log(name,'inbox/thread, visible composer, literal unsent drafts, isolation, scrolling and access gates pass');
 }
 assert.deepEqual(errors,[]);
}finally{await browser.close();}
