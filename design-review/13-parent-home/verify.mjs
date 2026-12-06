import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
const browser=await chromium.launch();
try {
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));const url=new URL('./index.html',import.meta.url).href;
 const capture=async name=>page.screenshot({path:fileURLToPath(new URL('./'+name+'.png',import.meta.url))});
 for(const [name,width,height] of [['phone',390,844],['desktop',1440,960],['narrow',320,740]]){
  await page.setViewportSize({width,height});await page.goto(url);await page.waitForTimeout(100);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  assert.equal(await page.evaluate(()=>{const ids=[...document.querySelectorAll('[id]')].map(x=>x.id);return ids.length===new Set(ids).size;}),true);
  assert.match(await page.locator('#together-title').innerText(),/Alex/);assert.match(await page.locator('#family-feedback-copy').innerText(),/No teacher feedback/);
  if(name!=='narrow')await capture(name+'-home');
  await page.locator('#open-family-study').click();assert.equal(await page.locator('#family-study-dialog').evaluate(e=>e.open),true);
  if(name!=='narrow')await capture(name+'-practice-chooser');
  await page.locator('#continue-family-study').click();assert.match(await page.locator('#practice-boundary').innerText(),/No practice session has started/);
  await page.keyboard.press('Escape');assert.equal(await page.locator('#family-study-dialog').evaluate(e=>e.open),false);assert.equal(await page.locator('#open-family-study').evaluate(e=>e===document.activeElement),true);
  await page.locator('#family-child').selectOption('jordan');assert.match(await page.locator('#family-work').innerText(),/No submission recorded here/);assert.match(await page.locator('#family-feedback-copy').innerText(),/Your definitions/);assert.match(await page.locator('#together-title').innerText(),/Jordan/);
  if(name==='desktop')await capture(name+'-feedback');
  if(name==='phone'){await page.locator('.teacher-feedback').evaluate(e=>window.scrollTo(0,e.getBoundingClientRect().top+scrollY-24));await page.waitForTimeout(100);await capture(name+'-feedback');}
  await page.locator('#open-family-study').click();assert.match(await page.locator('#study-dialog-title').innerText(),/Jordan/);await page.keyboard.press('Escape');
  await page.locator('#family-child').selectOption('alex');assert.doesNotMatch(await page.locator('#family-work').innerText(),/Reading response/);assert.match(await page.locator('#family-feedback-copy').innerText(),/No teacher feedback/);
  for(const state of ['pending','revoked','none']){await page.goto(url+'?link='+state);assert.equal(await page.locator('#family-child').count(),0);assert.equal(await page.locator('#family-study-dialog').count(),0);assert.equal(await page.locator('#family-link-empty').isVisible(),true);assert.doesNotMatch(await page.locator('body').innerText(),/Alex|Jordan|Cell transport/);if(name==='phone'&&state==='pending')await capture('phone-pending');}
  console.log(name+': child isolation, modal boundary/focus, pending/revoked/no-link views and overflow checks pass');
 }
 assert.deepEqual(errors,[]);
} finally {await browser.close();}
