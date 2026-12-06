import {chromium} from '@playwright/test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
const browser=await chromium.launch();
try{
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 const url=new URL('./index.html',import.meta.url).href;
 const capture=async name=>page.screenshot({path:fileURLToPath(new URL('./'+name+'.png',import.meta.url)),fullPage:false});
 for(const [name,width,height] of [['phone',390,844],['desktop',1440,960],['narrow',320,740]]){
  await page.setViewportSize({width,height});await page.goto(url);
  assert.equal(await page.locator('#check').isDisabled(),true);
  await page.locator('.answer').nth(1).click();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  if(name!=='narrow')await capture(name+'-question');
  await page.locator('#check').click();
  assert.match(await page.locator('#explanation').innerText(),/active transport/);
  assert.equal(await page.locator('.progress').getAttribute('aria-valuenow'),'1');
  await page.locator('#check').evaluate(e=>e.click());
  assert.equal(await page.locator('.progress').getAttribute('aria-valuenow'),'1');
  if(name!=='narrow')await capture(name+'-feedback');
  await page.locator('#next').click();await page.locator('#hint-button').click();
  await page.locator('.answer').nth(1).click();await page.locator('#check').click();
  assert.equal(await page.locator('#feedback-title').innerText(),'That’s right.');
  await page.locator('#next').click();await page.locator('.answer').nth(2).click();
  await page.locator('#check').click();await page.locator('#next').click();
  assert.equal(await page.locator('#score').innerText(),'2 / 3');
  assert.equal(await page.locator('#hint-count').innerText(),'1');
  assert.equal(await page.locator('#review-count').innerText(),'1');
  if(name!=='narrow')await capture(name+'-recap');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.locator('#retry').click();assert.equal(await page.locator('#position').innerText(),'Question 1 of 1');
  await page.locator('.answer').nth(0).click();await page.locator('#check').click();await page.locator('#next').click();
  assert.equal(await page.locator('#score').innerText(),'1 / 1');assert.equal(await page.locator('#review-count').innerText(),'0');
  console.log(name,'question, correction, hint counts, dedupe, recap and review pass');
 }
 assert.deepEqual(errors,[]);
}finally{await browser.close();}
