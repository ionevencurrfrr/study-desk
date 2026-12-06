import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes} from 'node:crypto';
import {chromium} from '@playwright/test';
import {createCommunityApp} from '../server/app.mjs';
import {createUser} from '../server/core.mjs';

/**
 * Synthetic, local-only screenshot gallery for the shared Study Desk community
 * and the preserved private /local desk.
 *
 * - One disposable SQLite database under the evidence directory; removed in finally.
 * - Loopback only. Every non-loopback browser request is aborted.
 * - No provider, email, push, SMS, analytics or AI calls.
 * - Fixtures are visibly synthetic (display names and content start with "QA").
 * - Real UI is used for all displayed states; API seeding is used for setup only,
 *   except the intentionally two-sided chat and head-to-head challenge flows,
 *   which are exercised through the actual UI for both students.
 *
 * Usage:
 *   PLAYWRIGHT_BROWSERS_PATH=... node scripts/community-gallery.mjs
 *   node scripts/community-gallery.mjs --static=dist --out=.cache/community-gallery
 *
 * Options:
 *   --static=<dir>   built Vite output (default: dist)
 *   --out=<dir>      evidence directory (default: .cache/community-gallery)
 *   --headed         run a visible Chromium window (local debugging only)
 *   --no-repo-coverage  do not refresh scripts/gallery-coverage.json
 */

const args = new Map();
for (const arg of process.argv.slice(2)) {
  if (arg === '--headed') args.set('headed', 'true');
  else if (arg === '--no-repo-coverage') args.set('no-repo-coverage', 'true');
  else if (arg.startsWith('--')) {
    const [key, ...rest] = arg.slice(2).split('=');
    args.set(key, rest.join('='));
  }
}
const repoRoot=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const staticDir = resolve(repoRoot, args.get('static') || 'dist');
const evidenceDir = resolve(repoRoot, args.get('out') || '.cache/community-gallery');
const screenshotsDir = join(evidenceDir, 'screenshots');
const runCoverageInRepo = !args.has('no-repo-coverage');
const viewport = {width: 1360, height: 900};
const mobileViewport = {width: 390, height: 844};

// Stable order, stable labels. The manifest is generated from successful shots
// in this order; coverage is a separate feature inventory, not a screenshot count.
const screenshotSpecs = [
  ['auth-login','signed-out','auth-login','Signed-out login'],
  ['auth-register','signed-out','auth-register','Registration form'],
  ['auth-recovery','signed-out','auth-recovery','Account recovery form'],
  ['auth-login-mobile','signed-out','auth-responsive','Signed-out login at phone width'],

  ['local-welcome','local','local-welcome','Private desk welcome and study tools'],
  ['local-onboarding','local','local-onboarding','Private desk setup questions'],
  ['local-dashboard','local','local-dashboard','Private desk dashboard'],
  ['local-import-ui','local','local-pdf-photo-extraction','PDF/photo import controls (UI only)'],
  ['local-library-review','local','local-library','Pasted notes review before saving'],
  ['local-flashcards','local','local-flashcards','Private flashcards from saved notes'],
  ['local-quiz','local','local-quiz','Private practice quiz from saved notes'],
  ['local-recaps','local','local-test-recaps','Test recap compose form'],
  ['local-recaps-review','local','local-test-recaps','Generated test recap review'],
  ['local-tutor','local','local-tutor','Private study tutor mode'],
  ['local-notes','local','local-tutor','Private smart notes mode'],
  ['local-cram','local','local-cram','Cram timer running'],
  ['local-practice-test','local','local-practice-test','Private practice test mode'],
  ['local-book','local','local-book','Private book study mode'],
  ['local-memory','local','local-memory','Private memory practice mode'],
  ['local-progress','local','local-progress','Private progress view'],
  ['local-settings','local','local-settings','Private settings view'],
  ['local-profile-create','local','local-encrypted-profile','Encrypted profile create form (UI only)'],
  ['local-profile-unlock','local','local-encrypted-profile','Encrypted profile unlock form (UI only)'],

  ['student-home','student','student-home','Student home'],
  ['student-home-mobile','student','student-home-responsive','Student home at phone width'],
  ['student-classes','student','student-classes','Student classes and join flow'],
  ['student-class-detail','student','student-class-detail','Student class detail and classmates'],
  ['student-schedule','student','student-schedule','Student Now / Next schedule'],
  ['student-sets','student','student-sets','Student published study set'],
  ['student-practice-questions','student','student-practice-quiz','Student practice quiz questions'],
  ['student-practice-result','student','student-practice-result','Student practice quiz result'],
  ['student-test-markers','student','student-test-markers','Past-test reports with counts'],
  ['student-peer-invite','student','student-peer-connection','Peer invitation waiting for response'],
  ['student-chat-student-view','student','student-chat','Student side of a real two-sided chat'],
  ['student-chat-peer-view','student','student-chat','Peer side of the same chat with reply'],
  ['student-challenge-invite','student','student-challenge-invite','Head-to-head invitation pending'],
  ['student-challenge-incoming-peer','student','student-challenge-invite','Invited peer accepts the challenge'],
  ['student-challenge-active','student','student-challenge-active','Accepted challenge ready to answer'],
  ['student-challenge-questions','student','student-challenge-questions','Challenge questions'],
  ['student-challenge-waiting','student','student-challenge-result','Challenge waiting for the other student'],
  ['student-challenge-completed','student','student-challenge-result','Completed challenge scores'],
  ['student-leaderboard','student','student-leaderboard','Opt-in class practice leaderboard'],
  ['student-assignments','student','student-assignments','Assignments with submission and teacher feedback'],
  ['student-settings','student','student-settings','Student account settings'],
  ['student-notifications','student','student-notifications','Student notification settings with inactive server'],
  ['student-peer-blocking','student','student-peer-blocking','Peer blocked after all chat and challenge evidence'],

  ['teacher-home','teacher','teacher-home','Teacher home'],
  ['teacher-classes','teacher','teacher-classes','Teacher sections and create form'],
  ['teacher-class-detail','teacher','teacher-class-detail','Teacher managed section, announcements and discussions'],
  ['teacher-class-posts','teacher','teacher-class-detail','Announcement and discussion feed'],
  ['teacher-roster','teacher','teacher-roster','Pending and approved roster controls'],
  ['teacher-sets','teacher','teacher-sets','Draft and published study sets'],
  ['teacher-set-review','teacher','teacher-set-review','Draft study set cards under review'],
  ['teacher-homework-review','teacher','teacher-submissions-feedback','Assignment submissions and feedback'],
  ['teacher-progress','teacher','teacher-progress','Class progress'],
  ['teacher-moderation','teacher','teacher-moderation','Reports and support review queue'],
  ['teacher-settings','teacher','teacher-settings','Teacher account settings'],
  ['teacher-notifications','teacher','teacher-notifications','Teacher notification settings with inactive server'],

  ['parent-home','parent','parent-home','Parent home'],
  ['parent-family-child-work','parent','parent-family-child-work','Approved child work and feedback'],
  ['parent-quiz-questions','parent','parent-family-quiz','Parent quiz from permitted class set'],
  ['parent-quiz-result','parent','parent-family-quiz','Parent quiz checked result'],
  ['parent-settings','parent','parent-settings','Parent account settings'],
  ['parent-notifications','parent','parent-notifications','Parent notification settings with inactive server'],
  ['parent-notifications-attention','parent','parent-notifications','Parent attention detail from push API'],

  ['admin-home','admin','admin-home','Principal home'],
  ['admin-school-overview','admin','admin-school-overview','School overview'],
  ['admin-approvals','admin','admin-account-approvals','Account approvals'],
  ['admin-moderation','admin','admin-moderation','School-wide moderation queue'],
  ['admin-family-requests','admin','admin-family-approvals','Family link approvals'],
  ['admin-settings','admin','admin-settings','Principal account settings'],
  ['admin-notifications','admin','admin-notifications','Principal notification settings with inactive server']
].map(([id,role,feature,label])=>({id,role,feature,label,file:`screenshots/${id}.png`}));

const featureSpecs = [
  {role:'signed-out',feature:'auth-login',label:'Sign-in',screenshots:['auth-login']},
  {role:'signed-out',feature:'auth-register',label:'Registration form',screenshots:['auth-register']},
  {role:'signed-out',feature:'auth-recovery',label:'Recovery code flow',screenshots:['auth-recovery']},
  {role:'signed-out',feature:'auth-responsive',label:'Sign-in at phone width',screenshots:['auth-login-mobile']},

  {role:'local',feature:'local-welcome',label:'Private desk welcome',screenshots:['local-welcome']},
  {role:'local',feature:'local-onboarding',label:'Private desk setup',screenshots:['local-onboarding']},
  {role:'local',feature:'local-dashboard',label:'Private desk dashboard',screenshots:['local-dashboard']},
  {role:'local',feature:'local-library',label:'Paste and review study material',screenshots:['local-library-review']},
  {role:'local',feature:'local-flashcards',label:'Private flashcards',screenshots:['local-flashcards']},
  {role:'local',feature:'local-quiz',label:'Private practice quiz',screenshots:['local-quiz']},
  {role:'local',feature:'local-pdf-photo-extraction',label:'PDF/photo import UI',screenshots:['local-import-ui'],notes:'UI state only: the real add-material panel shows the file/drop controls and paste path. No PDF or photo was extracted in this run, so OCR/PDF extraction is not claimed as tested.'},
  {role:'local',feature:'local-test-recaps',label:'Test recaps',screenshots:['local-recaps','local-recaps-review'],notes:'Real recap compose and generated review states from synthetic text; the recap was saved for the guest session. Underlying text generation is not graded or OCR-related.'},
  {role:'local',feature:'local-tutor',label:'Tutor and notes modes',screenshots:['local-tutor','local-notes'],notes:'Study tutor and Smart notes rendered from the same saved synthetic material.'},
  {role:'local',feature:'local-cram',label:'Cram timer',screenshots:['local-cram'],notes:'Running timer captured after starting a 5-minute cram session; the timer was not run to completion.'},
  {role:'local',feature:'local-encrypted-profile',label:'Encrypted local profile UI',screenshots:['local-profile-create','local-profile-unlock'],notes:'UI states only: create form with empty fields, then the unlock form after a disposable profile was created in a throwaway browser context. No real credential is used or recorded, and encryption strength was not audited.'},
  {role:'local',feature:'local-practice-test',label:'Practice test mode',screenshots:['local-practice-test'],notes:'Rendered from saved synthetic material via the My desk tool card.'},
  {role:'local',feature:'local-book',label:'Book study mode',screenshots:['local-book'],notes:'Rendered from the saved synthetic document.'},
  {role:'local',feature:'local-memory',label:'Memory practice mode',screenshots:['local-memory'],notes:'Rendered from saved synthetic material via the My desk tool card.'},
  {role:'local',feature:'local-progress',label:'Progress view',screenshots:['local-progress'],notes:'Visible local progress view from the guest session.'},
  {role:'local',feature:'local-settings',label:'Settings view',screenshots:['local-settings'],notes:'Visible local settings view from the guest session.'},

  {role:'student',feature:'student-home',label:'Home and quick links',screenshots:['student-home','student-home-mobile']},
  {role:'student',feature:'student-classes',label:'Classes and join flow',screenshots:['student-classes']},
  {role:'student',feature:'student-class-detail',label:'Class detail and classmates',screenshots:['student-class-detail']},
  {role:'student',feature:'student-schedule',label:'Now / Next schedule',screenshots:['student-schedule']},
  {role:'student',feature:'student-sets',label:'Published study set',screenshots:['student-sets']},
  {role:'student',feature:'student-practice-quiz',label:'Practice quiz questions',screenshots:['student-practice-questions']},
  {role:'student',feature:'student-practice-result',label:'Server-checked quiz result',screenshots:['student-practice-result']},
  {role:'student',feature:'student-test-markers',label:'Past-test reports',screenshots:['student-test-markers']},
  {role:'student',feature:'student-peer-connection',label:'Peer invitation and accepted connection',screenshots:['student-peer-invite','student-chat-student-view']},
  {role:'student',feature:'student-chat',label:'Two-sided peer chat',screenshots:['student-chat-student-view','student-chat-peer-view']},
  {role:'student',feature:'student-challenge-invite',label:'Challenge invitation',screenshots:['student-challenge-invite','student-challenge-incoming-peer']},
  {role:'student',feature:'student-challenge-active',label:'Accepted challenge',screenshots:['student-challenge-active']},
  {role:'student',feature:'student-challenge-questions',label:'Challenge questions',screenshots:['student-challenge-questions']},
  {role:'student',feature:'student-challenge-result',label:'Challenge waiting and completed result',screenshots:['student-challenge-waiting','student-challenge-completed']},
  {role:'student',feature:'student-leaderboard',label:'Opt-in class leaderboard',screenshots:['student-leaderboard']},
  {role:'student',feature:'student-assignments',label:'Assignments',screenshots:['student-assignments']},
  {role:'student',feature:'student-submission',label:'Received submission and teacher feedback',screenshots:['student-assignments']},
  {role:'student',feature:'student-settings',label:'Account settings',screenshots:['student-settings']},
  {role:'student',feature:'student-peer-blocking',label:'Peer blocking',screenshots:['student-peer-blocking'],notes:'Captured last, after all two-sided chat, challenge and other portal screenshots. A real block was confirmed through the UI; the server then revokes chat, invitations and the connection both ways.'},
  {role:'student',feature:'student-notifications',label:'Notification settings (inactive server)',screenshots:['student-notifications'],optional:true,notes:'Rendered inside My account by the frontend integration. Captured only when GET /api/push/config reports configured:false; no key or subscription is fabricated.'},

  {role:'teacher',feature:'teacher-home',label:'Home',screenshots:['teacher-home']},
  {role:'teacher',feature:'teacher-classes',label:'Classes',screenshots:['teacher-classes']},
  {role:'teacher',feature:'teacher-class-create',label:'Create section form',screenshots:['teacher-classes']},
  {role:'teacher',feature:'teacher-roster',label:'Manage pending/approved roster',screenshots:['teacher-roster']},
  {role:'teacher',feature:'teacher-announcements',label:'Announcements',screenshots:['teacher-class-detail','teacher-class-posts']},
  {role:'teacher',feature:'teacher-discussions',label:'Class discussions',screenshots:['teacher-class-detail','teacher-class-posts']},
  {role:'teacher',feature:'teacher-sets-draft',label:'Draft study set',screenshots:['teacher-sets','teacher-set-review']},
  {role:'teacher',feature:'teacher-sets-review',label:'Draft cards review',screenshots:['teacher-set-review']},
  {role:'teacher',feature:'teacher-sets-published',label:'Published class set',screenshots:['teacher-sets']},
  {role:'teacher',feature:'teacher-submissions-feedback',label:'Assignment submissions and feedback',screenshots:['teacher-homework-review']},
  {role:'teacher',feature:'teacher-progress',label:'Class progress',screenshots:['teacher-progress']},
  {role:'teacher',feature:'teacher-moderation',label:'Reports and support',screenshots:['teacher-moderation','teacher-class-detail']},
  {role:'teacher',feature:'teacher-settings',label:'Account settings',screenshots:['teacher-settings']},
  {role:'teacher',feature:'teacher-notifications',label:'Notification settings (inactive server)',screenshots:['teacher-notifications'],optional:true,notes:'Captured only when the notification section is mounted and the real local server reports push as unconfigured.'},

  {role:'parent',feature:'parent-home',label:'Home',screenshots:['parent-home']},
  {role:'parent',feature:'parent-family-child-work',label:'Approved linked child work',screenshots:['parent-family-child-work']},
  {role:'parent',feature:'parent-family-quiz',label:'Parent quiz and checked result',screenshots:['parent-quiz-questions','parent-quiz-result']},
  {role:'parent',feature:'parent-settings',label:'Account settings',screenshots:['parent-settings']},
  {role:'parent',feature:'parent-notifications',label:'Notification settings (inactive server)',screenshots:['parent-notifications'],optional:true,notes:'Captured only when the notification section is mounted and push is unconfigured.'},
  {role:'parent',feature:'parent-notifications-attention',label:'Parent attention detail',screenshots:['parent-notifications-attention'],optional:true,notes:'Detail card backed by GET /api/push/attention. Not captured when the card is absent or push is configured.'},

  {role:'admin',feature:'admin-home',label:'Home',screenshots:['admin-home']},
  {role:'admin',feature:'admin-school-overview',label:'School overview',screenshots:['admin-school-overview']},
  {role:'admin',feature:'admin-account-approvals',label:'Account approvals',screenshots:['admin-approvals']},
  {role:'admin',feature:'admin-moderation',label:'School-wide moderation',screenshots:['admin-moderation']},
  {role:'admin',feature:'admin-family-approvals',label:'Family link approvals',screenshots:['admin-family-requests']},
  {role:'admin',feature:'admin-settings',label:'Account settings',screenshots:['admin-settings']},
  {role:'admin',feature:'admin-notifications',label:'Notification settings (inactive server)',screenshots:['admin-notifications'],optional:true,notes:'Captured only when the notification section is mounted and push is unconfigured.'}
];

const NAV = {
  home:/^(My day|Home|Dashboard)$/i,
  classes:/^(Classes?|Classrooms?)$/i,
  homework:/^(Homework|Assignments)$/i,
  sets:/^Study sets$/i,
  schedule:/^(Now\s*&\s*next|Now \/ Next|Schedule)$/i,
  peers:/^(Friends|Study buddies|Peers)$/i,
  family:/^(Family( access)?|Family homework)$/i,
  admin:/^(School overview|School admin|Admin( overview)?|School)$/i,
  progress:/^(Class progress|Progress)$/i,
  moderation:/^(Reports\s*(?:&|and)?\s*support|Reports|Moderation)$/i,
  settings:/^(My account|Account settings|Settings|Account)$/i
};

const SHOT_CSS = `
  *,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition:none!important;caret-color:transparent!important}
  html{scroll-behavior:auto!important}
  .skip-link{display:none!important}
`;

const password = randomBytes(24).toString('base64url');
const accounts = {
  teacher:{username:'qa.teacher',displayName:'QA Elena Rivera',role:'teacher',campus:'rdhs',verified:true,ageBand:'18+',guardianConsent:null},
  student:{username:'qa.ana',displayName:'QA Ana Lee',role:'student',campus:'rdhs',verified:false,ageBand:'13-17',guardianConsent:{declared:true}},
  peer:{username:'qa.marcus',displayName:'QA Marcus Chen',role:'student',campus:'rdhs',verified:false,ageBand:'13-17',guardianConsent:{declared:true}},
  parent:{username:'qa.dana',displayName:'QA Dana Lee',role:'parent',campus:'rdhs',verified:false,ageBand:'18+',guardianConsent:null},
  admin:{username:'qa.principal',displayName:'QA Morgan Ellis',role:'admin',campus:'rdhs',verified:true,ageBand:'18+',guardianConsent:null},
  pending:{username:'qa.riley',displayName:'QA Riley Park',role:'student',campus:'rdhs',verified:false,ageBand:'13-17',guardianConsent:{declared:true}}
};

const state = {
  base:'', browser:null, app:null, dbDir:null,
  manifest:[], failures:[], pageErrors:[], shots:new Map(), actors:{},
  room:null, draftSet:null, publishedSet:null, assignment:null, familyLink:null,
  messageReport:null, pushConfig:undefined, fixtures:{}, blockedExternal:[]
};

function log(...parts){ console.log(...parts); }
function msgOf(error){ return error instanceof Error ? error.message : String(error); }
function publicManifestEntry(spec,status='captured'){
  return {id:spec.id,role:spec.role,feature:spec.feature,label:spec.label,file:spec.file,status};
}
async function writeJson(path,value){ await writeFile(path,JSON.stringify(value,null,2)+'\n'); }

async function preparePage(page){
  await page.addStyleTag({content:SHOT_CSS}).catch(()=>{});
}

async function shot(spec,{page,locator,fullPage=true,note}={}){
  if(state.shots.has(spec.id)) throw new Error(`duplicate screenshot id ${spec.id}`);
  assert.ok(page,`no page for ${spec.id}`);
  try{
    await preparePage(page);
    if(locator){
      const matches=await locator.count();
      if(matches!==1)throw new Error(`screenshot locator for ${spec.id} matched ${matches} elements`);
      await locator.first().waitFor({state:'visible',timeout:15000});
      await locator.first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(120);
      await locator.first().screenshot({path:join(evidenceDir,spec.file),animations:'disabled',caret:'hide'});
    }else{
      await page.evaluate(()=>window.scrollTo(0,0)).catch(()=>{});
      await page.waitForTimeout(80);
      await page.screenshot({path:join(evidenceDir,spec.file),fullPage,animations:'disabled',caret:'hide'});
    }
    const entry=publicManifestEntry(spec);
    if(note) entry.note=note;
    state.shots.set(spec.id,entry);
    state.manifest.push(entry);
    log('SHOT',spec.id,spec.file);
    return true;
  }catch(error){
    const failure={id:spec.id,step:'screenshot',error:msgOf(error)};
    state.failures.push(failure);
    console.error('SHOT FAILED',spec.id,msgOf(error));
    return false;
  }
}

async function step(name,fn){
  try{ return await fn(); }
  catch(error){
    state.failures.push({id:name,step:'step',error:msgOf(error)});
    console.error('STEP FAILED',name,msgOf(error));
    return undefined;
  }
}

function blockExternal(context,base){
  return context.route('**/*',route=>{
    const url=route.request().url();
    if(url.startsWith(base)||url.startsWith('data:')||url.startsWith('blob:')||url.startsWith('about:'))return route.continue();
    try{
      const origin=new URL(url).origin;
      if(!state.blockedExternal.includes(origin))state.blockedExternal.push(origin);
    }catch{
      if(!state.blockedExternal.includes('invalid-url'))state.blockedExternal.push('invalid-url');
    }
    return route.abort();
  });
}

async function newContext(viewportSize=viewport){
  const context=await state.browser.newContext({viewport:viewportSize,serviceWorkers:'block'});
  await blockExternal(context,state.base);
  return context;
}

async function signInThroughUi(key){
  const account=accounts[key];
  const context=await newContext();
  const page=await context.newPage();
  page.on('pageerror',error=>state.pageErrors.push(`${key}: ${error.message}`));
  page.on('console',message=>{if(message.type()==='error')state.pageErrors.push(`${key} console: ${message.text()}`);});
  await page.goto(state.base+'/?signin',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Username',{exact:true}).waitFor({timeout:15000});
  await page.getByLabel('Username',{exact:true}).fill(account.username);
  await page.getByLabel('Password',{exact:true}).fill(password);
  await page.getByRole('button',{name:/^(Sign in|Log in)$/}).first().click();
  const navigation=page.locator('nav[aria-label*="Community navigation" i], aside nav').first();
  await navigation.waitFor({timeout:20000});
  const me=await (await context.request.get(state.base+'/api/auth/me')).json();
  assert.ok(me.user,`${key} did not receive a session`);
  return {key,context,page,csrf:me.csrfToken,user:me.user,displayName:account.displayName};
}

async function apiSignIn(key){
  const account=accounts[key];
  const context=await newContext();
  const response=await context.request.post(state.base+'/api/auth/login',{
    headers:{origin:state.base},data:{username:account.username,password}
  });
  assert.ok(response.ok(),`API login for ${key}: ${response.status()} ${await response.text()}`);
  const me=await (await context.request.get(state.base+'/api/auth/me')).json();
  assert.ok(me.user,`API login for ${key} had no user`);
  return {key,context,page:null,csrf:me.csrfToken,user:me.user,displayName:account.displayName};
}

async function api(actor,path,body,method){
  const response=await actor.context.request.fetch(state.base+'/api'+path,{
    method:method||(body===undefined?'GET':'POST'),
    headers:{origin:state.base,'x-csrf-token':actor.csrf,...(body===undefined?{}:{'content-type':'application/json'})},
    data:body===undefined?undefined:JSON.stringify(body)
  });
  const text=await response.text();
  let data;
  try{ data=text?JSON.parse(text):null; }catch{ data={raw:text}; }
  assert.ok(response.ok(),`${method||(body===undefined?'GET':'POST')} ${path}: ${response.status()} ${data?.error||text}`);
  return data;
}

async function nav(actor,key,{heading}={}){
  const page=actor.page;
  assert.ok(page,`${actor.key} has no UI page`);
  let scope=page.locator('nav[aria-label="Community navigation"]');
  if(!(await scope.count()))scope=page.locator('nav[aria-label*="Community navigation" i]');
  if(!(await scope.count()))scope=page.locator('aside nav').first();
  let button=scope.getByRole('button',{name:NAV[key]});
  if(!(await button.count())){
    const toggle=page.getByRole('button',{name:/Toggle community navigation/i});
    if(await toggle.count())await toggle.click();
    button=scope.getByRole('button',{name:NAV[key]});
  }
  assert.ok(await button.count(),`navigation item ${key} (${String(NAV[key])}) not found`);
  await button.first().click();
  await page.waitForTimeout(180);
  if(heading)await page.getByRole('heading',{name:heading}).first().waitFor({timeout:15000});
}

async function reloadActor(actor){
  if(!actor.page)return;
  await actor.page.reload({waitUntil:'domcontentloaded'});
  await actor.page.locator('nav[aria-label*="Community navigation" i], aside nav').first().waitFor({timeout:20000});
  await preparePage(actor.page);
}

// Push is optional and must never be shown as configured when this local fixture
// has no VAPID keys. GET /api/push/config is authoritative. The notification
// section is captured only when the real server answers configured:false and
// the real UI renders its "not set up on this server" state; no key or browser
// subscription is injected anywhere.
async function pushConfig(actor){
  if(state.pushConfig!==undefined)return state.pushConfig;
  try{
    const response=await actor.context.request.get(state.base+'/api/push/config');
    if(!response.ok()){ state.pushConfig=null; return null; }
    const data=await response.json();
    state.pushConfig=data&&typeof data==='object'?data:null;
    return state.pushConfig;
  }catch{
    state.pushConfig=null;
    return null;
  }
}

async function notificationSection(actor){
  const config=await pushConfig(actor);
  if(!config||config.configured!==false)return null;
  const page=actor.page;
  if(!page)return null;
  let section=page.locator('section[aria-labelledby="notification-settings-title"]');
  if(!(await section.count())){
    const heading=page.getByRole('heading',{name:'Notifications',exact:true});
    if(!(await heading.count()))return null;
    section=heading.first().locator('xpath=ancestor::section[1]');
  }
  if(!(await section.count()))return null;
  try{
    await section.first().waitFor({state:'visible',timeout:12000});
    await section.getByRole('heading',{name:'This browser',exact:true}).first().waitFor({timeout:12000});
    await page.getByText(/Checking this browser’s notification support/i).waitFor({state:'hidden',timeout:12000}).catch(()=>{});
  }catch{
    return null;
  }
  return section.first();
}

async function captureNotifications(actor,screenshotId,attentionId){
  const section=await notificationSection(actor);
  if(!section){
    log('NOTIFICATIONS skipped',actor.key,'(push API unavailable, configured, or section not mounted)');
    return false;
  }
  const inactive=section.getByText(/Notifications are not set up on this server/i);
  if(!(await inactive.count())){
    log('NOTIFICATIONS skipped',actor.key,'(real inactive-server notice not rendered)');
    return false;
  }
  const turnOn=section.getByRole('button',{name:'Turn on notifications',exact:true});
  if(await turnOn.count()&&await turnOn.isEnabled()){
    log('NOTIFICATIONS skipped',actor.key,'(controls enabled; refusing to imply a configured channel)');
    return false;
  }
  const spec=screenshotSpecs.find(item=>item.id===screenshotId);
  if(!spec)throw new Error(`unknown notification screenshot ${screenshotId}`);
  await shot(spec,{page:actor.page,locator:section});
  if(attentionId){
    let card=null;
    try{
      const response=await actor.context.request.get(state.base+'/api/push/attention');
      if(response.ok()){
        const body=await response.json();
        const item=body?.item;
        const items=[...(item?.overdue?.items??[]),...(item?.dueTomorrow?.items??[])];
        const first=items[0];
        if(first?.title){
          await section.getByText(first.title,{exact:false}).first().waitFor({timeout:10000}).catch(()=>{});
          const candidate=section.locator('section.community-card').filter({hasText:first.title}).first();
          if(await candidate.count())card=candidate;
        }
      }
    }catch{
      // Fall through to the heading-based locator below.
    }
    if(!card){
      const heading=section.getByRole('heading',{name:/Needs attention|Needs checking|Overdue|Assignment updates/i});
      if(await heading.count()){
        const candidate=heading.first().locator('xpath=ancestor::section[contains(@class,"community-card")][1]');
        if(await candidate.count())card=candidate;
      }
    }
    if(card&&await card.count()){
      const attentionSpec=screenshotSpecs.find(item=>item.id===attentionId);
      if(attentionSpec)await shot(attentionSpec,{page:actor.page,locator:card.first()});
    }else{
      log('NOTIFICATIONS attention card not captured for',actor.key);
    }
  }
  return true;
}

function tomorrowSchoolDate(){
  return new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'})
    .format(new Date(Date.now()+86400000));
}

function schoolDateOffset(days){
  return new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'})
    .format(new Date(Date.now()+days*86400000));
}

function answersForQuestions(questions,cards){
  const byPrompt=new Map(cards.map(card=>[String(card.prompt).trim(),card.answer]));
  return {answers:Object.fromEntries(questions.map(question=>[question.id,byPrompt.get(String(question.prompt).trim())??'QA answer'])),byPrompt};
}

async function fillVisibleQuestions(page,root,cards){
  const fieldsets=root.locator('fieldset');
  const count=await fieldsets.count();
  assert.ok(count>0,'no question fieldsets');
  for(let index=0;index<count;index++){
    const fieldset=fieldsets.nth(index);
    const legend=await fieldset.locator('legend').innerText();
    const prompt=legend.replace(/^\s*\d+\.\s*/,'').trim();
    const answer=cards.find(card=>String(card.prompt).trim()===prompt)?.answer;
    assert.ok(answer,`no seeded answer for challenge/quiz prompt: ${prompt}`);
    const radios=fieldset.locator('input[type="radio"]');
    if(await radios.count()){
      const matching=fieldset.locator('label').filter({hasText:answer});
      assert.ok(await matching.count(),`no option matching ${answer}`);
      await matching.last().click();
    }else{
      await fieldset.locator('input:not([type="radio"]), textarea').first().fill(answer);
    }
  }
}

async function createFixtureUsers(){
  for(const [key,definition] of Object.entries(accounts)){
    const record=createUser(state.app.store,{...definition,password});
    state.fixtures[key]=record;
    state.actors[key]={record};
  }
}

async function seedCommunity(){
  const teacher=state.actors.teacher,student=state.actors.student,peer=state.actors.peer,parent=state.actors.parent,admin=state.actors.admin,pending=state.actors.pending;

  const created=await api(teacher,'/classes',{
    title:'QA Biology II',subject:'Biology',period:'Period 2',term:'2026-2027',
    schedule:[{days:[0,1,2,3,4,5,6],start:'00:00',end:'23:59'}],timeZone:'America/New_York'
  });
  const room=created.item;
  state.room=room;

  await api(student,'/classes/join',{code:room.code});
  await api(peer,'/classes/join',{code:room.code});
  await api(pending,'/classes/join',{code:room.code});
  for(const actor of [student,peer]){
    await api(teacher,`/classes/${room.id}/memberships/${actor.record.id}`,{status:'approved'},'PATCH');
  }

  const cards=[
    {prompt:'diffusion',answer:'Movement of particles from high to low concentration'},
    {prompt:'osmosis',answer:'Movement of water across a semipermeable membrane'},
    {prompt:'active transport',answer:'Movement of particles against the concentration gradient'},
    {prompt:'equilibrium',answer:'Equal concentration on both sides'},
    {prompt:'semipermeable',answer:'Allows some particles to pass through'}
  ];
  const draft=await api(teacher,'/sets',{
    title:'QA Photosynthesis draft',subject:'Biology',classId:room.id,
    sourceText:'Synthetic QA fixture. Chlorophyll = green pigment that captures light.\nStomata = openings for gas exchange.',
    cards:[
      {prompt:'chlorophyll',answer:'Green pigment that captures light'},
      {prompt:'stomata',answer:'Openings for gas exchange'}
    ]
  });
  state.draftSet=draft.item;
  const published=await api(teacher,'/sets',{
    title:'QA Cell transport vocabulary',subject:'Biology',classId:room.id,
    sourceText:'Synthetic QA fixture for cell transport vocabulary.',
    cards
  });
  state.publishedSet=published.item;
  await api(teacher,`/sets/${published.item.id}/publish`,{published:true});

  for(const card of published.item.cards.slice(0,2)){
    await api(student,`/sets/${published.item.id}/test-markers`,{cardId:card.id,version:published.item.version,acknowledgedReleased:true});
  }
  await api(peer,`/sets/${published.item.id}/test-markers`,{cardId:published.item.cards[0].id,version:published.item.version,acknowledgedReleased:true});

  // Seed real practice events so class progress and the opt-in leaderboard are meaningful.
  for(const actor of [student,peer]){
    const start=await api(actor,`/sets/${published.item.id}/practice`,{mode:'quiz',count:5});
    const {answers}=answersForQuestions(start.item.questions,published.item.cards);
    await api(actor,`/practice/${start.item.attemptId}/submit`,{answers});
    await api(actor,'/me',{leaderboardOptIn:true},'PATCH');
  }

  const announcement=await api(teacher,`/classes/${room.id}/posts`,{
    kind:'announcement',title:'QA lab safety reminder',
    body:'Synthetic QA fixture: goggles on before the cell transport lab. Bring your completed vocabulary notes.'
  });
  await api(teacher,`/classes/${room.id}/posts`,{
    kind:'discussion',body:'Synthetic QA fixture: Which transport type is hardest to spot in a diagram, and why?'
  });
  await api(student,`/classes/${room.id}/posts`,{
    kind:'discussion',body:'Synthetic QA fixture: Osmosis is the one I mix up with diffusion. Can we review it Friday?'
  });
  await api(student,`/classes/${room.id}/posts/${announcement.item.id}/report`,{
    reason:'off_topic',details:'Synthetic QA fixture report for the teacher moderation card.'
  });

  const assignment=await api(teacher,'/homework/assignments',{
    classId:room.id,title:'QA Cell transport lab',subject:'Biology',
    instructions:'Synthetic QA fixture: explain diffusion and osmosis in one sentence each.',
    dueDate:tomorrowSchoolDate(),dueTime:'09:00'
  });
  state.assignment=assignment.item;
  await api(student,`/homework/${assignment.item.id}/submissions`,{
    text:'Synthetic QA answer: Diffusion moves particles down a concentration gradient; osmosis moves water across a membrane.'
  });
  await api(teacher,`/homework/${assignment.item.id}/feedback`,{
    studentId:student.record.id,text:'Synthetic QA feedback: clear contrast—add one example from the lab.'
  });
  // Deliberately unsubmitted and overdue: this gives the parent attention card
  // (GET /api/push/attention) real synthetic data without contacting any provider.
  await api(teacher,'/homework/assignments',{
    classId:room.id,title:'QA Reading check',subject:'Biology',
    instructions:'Synthetic QA fixture: one overdue assignment used only for attention-state evidence.',
    dueDate:schoolDateOffset(-3),dueTime:'09:00'
  });

  const link=await api(parent,'/family/requests',{childUsername:student.record.username,relationship:'Guardian (synthetic QA)'});
  state.familyLink=link.item;
  await api(admin,`/family/requests/${link.item.id}`,{status:'approved'},'PATCH');
}

async function captureSignedOut(){
  await step('signed-out screenshots',async()=>{
    const context=await newContext();
    const page=await context.newPage();
    page.on('pageerror',error=>state.pageErrors.push(`signed-out: ${error.message}`));
    await page.goto(state.base+'/?signin',{waitUntil:'domcontentloaded'});
    await page.getByLabel('Username',{exact:true}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='auth-login'),{page});
    await page.getByRole('button',{name:'Create an account',exact:true}).click();
    await page.getByLabel('Display name',{exact:true}).waitFor();
    await shot(screenshotSpecs.find(spec=>spec.id==='auth-register'),{page});
    await page.getByRole('button',{name:'Back to sign in',exact:true}).click();
    await page.getByRole('button',{name:'Use recovery code',exact:true}).click();
    await page.getByLabel('Recovery code',{exact:true}).waitFor();
    await shot(screenshotSpecs.find(spec=>spec.id==='auth-recovery'),{page});
    await context.close();

    const mobileContext=await newContext(mobileViewport);
    const mobilePage=await mobileContext.newPage();
    await mobilePage.goto(state.base+'/?signin',{waitUntil:'domcontentloaded'});
    await mobilePage.getByLabel('Username',{exact:true}).waitFor();
    await shot(screenshotSpecs.find(spec=>spec.id==='auth-login-mobile'),{page:mobilePage});
    await mobileContext.close();
  });
}

const localNotes=[
  'Diffusion = movement of particles from high to low concentration.',
  'Osmosis = movement of water across a semipermeable membrane.',
  'Active transport = movement of particles against the concentration gradient.',
  'Equilibrium = equal concentration on both sides.',
  'Semipermeable = allows some particles to pass through.'
].join('\n');

async function captureLocal(){
  await step('private /local screenshots',async()=>{
    const context=await newContext();
    const page=await context.newPage();
    page.on('pageerror',error=>state.pageErrors.push(`local: ${error.message}`));
    await page.goto(state.base+'/local',{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:/Start studying/i}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='local-welcome'),{page});
    await page.getByRole('button',{name:/Continue as guest/i}).click();
    await page.getByRole('heading',{name:/What grade are you studying/i}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='local-onboarding'),{page});
    await page.getByRole('button',{name:'Skip setup',exact:true}).click();
    await page.getByRole('heading',{name:/Make room for understanding/i}).waitFor({timeout:20000});
    await shot(screenshotSpecs.find(spec=>spec.id==='local-dashboard'),{page});

    await page.getByRole('button',{name:/Add study material/i}).first().click();
    await page.getByRole('heading',{name:/Your study materials/i}).waitFor({timeout:15000});
    const addPanel=page.locator('.add-panel');
    await addPanel.waitFor({timeout:15000});
    // UI evidence only: the real import controls are visible, but no PDF or
    // photo is fed through OCR in this run.
    await shot(screenshotSpecs.find(spec=>spec.id==='local-import-ui'),{page,locator:addPanel});
    await page.getByPlaceholder(/Paste plain text from your notes/i).fill(localNotes);
    await page.getByRole('button',{name:'Add pasted text',exact:true}).click();
    await page.getByRole('heading',{name:'Check your text',exact:true}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='local-library-review'),{page});
    await page.getByRole('button',{name:/Add to study desk/i}).click();
    await page.getByRole('heading',{name:'Saved materials',exact:true}).waitFor({timeout:15000});

    const localNav=page.locator('nav[aria-label="Main navigation"]');
    await localNav.getByRole('button',{name:'Flashcards',exact:true}).click();
    await page.getByText(/Card practice/i).first().waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='local-flashcards'),{page});

    await localNav.getByRole('button',{name:'Quizzes',exact:true}).click();
    await page.getByRole('heading',{name:'Practice quiz',exact:true}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='local-quiz'),{page});

    await localNav.getByRole('button',{name:'Test recaps',exact:true}).click();
    await page.getByRole('heading',{name:'Test recaps',exact:true}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='local-recaps'),{page});
    await page.getByLabel('Recap title',{exact:true}).fill('QA cell transport recap');
    await page.getByLabel('What do you remember?',{exact:true}).fill([
      'Q: What is diffusion? Answer: Movement of particles from high to low concentration.',
      'Q: What is osmosis? Answer: Movement of water across a semipermeable membrane.',
      'Q: What is active transport? Answer: Movement of particles against the concentration gradient.'
    ].join('\n'));
    await page.getByRole('button',{name:'Generate recap',exact:true}).click();
    await page.getByRole('heading',{name:'Review your recap',exact:true}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='local-recaps-review'),{page});
    await page.getByRole('button',{name:'Save recap',exact:true}).click();
    await page.getByRole('status').filter({hasText:/Saved for this guest session only/i}).waitFor({timeout:15000});

    await localNav.getByRole('button',{name:'Study tutor',exact:true}).click();
    await page.locator('.study-panel').waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='local-tutor'),{page});

    await localNav.getByRole('button',{name:'Smart notes',exact:true}).click();
    await page.getByRole('heading',{name:'Smart notes',exact:true}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='local-notes'),{page});

    await localNav.getByRole('button',{name:'Cram mode',exact:true}).click();
    await page.getByRole('heading',{name:'Use the time you have.',exact:true}).waitFor({timeout:15000});
    await page.getByRole('button',{name:'5 minutes',exact:true}).click();
    await page.getByRole('button',{name:'Start cram session',exact:true}).click();
    await page.locator('.timer-row strong').waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='local-cram'),{page});

    await localNav.getByRole('button',{name:'Progress',exact:true}).click();
    await page.getByRole('heading',{name:'Your learning, in progress.',exact:true}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='local-progress'),{page});

    await localNav.getByRole('button',{name:'Settings',exact:true}).click();
    await page.getByRole('heading',{name:'Make studying work for you.',exact:true}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='local-settings'),{page});

    await localNav.getByRole('button',{name:'My desk',exact:true}).click();
    await page.getByRole('button',{name:/Practice test/i}).first().click();
    await page.getByRole('heading',{name:'Practice test',exact:true}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='local-practice-test'),{page});

    await localNav.getByRole('button',{name:'My desk',exact:true}).click();
    await page.getByRole('button',{name:/Book study/i}).first().click();
    await page.getByRole('heading',{name:'Book study',exact:true}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='local-book'),{page});

    await localNav.getByRole('button',{name:'My desk',exact:true}).click();
    await page.getByRole('button',{name:/Memory practice/i}).first().click();
    await page.locator('.study-panel').waitFor({timeout:15000});
    await page.getByRole('button',{name:'Help me memorize this',exact:true}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='local-memory'),{page});
    await context.close();
  });

  await step('encrypted local profile UI states',async()=>{
    // Fresh browser context: the disposable profile exists only inside this
    // throwaway IndexedDB and is removed with the context. No real password is
    // used, displayed, logged or persisted anywhere else.
    const context=await newContext();
    const page=await context.newPage();
    page.on('pageerror',error=>state.pageErrors.push(`local-profile: ${error.message}`));
    await page.goto(state.base+'/local',{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:/Start studying/i}).waitFor({timeout:15000});
    await page.getByRole('button',{name:/Start studying/i}).click();
    const createForm=page.locator('form.vault-form').filter({hasText:'Create account'}).first();
    await createForm.getByRole('heading',{name:'Create account',exact:true}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='local-profile-create'),{page,locator:page.locator('.vault-panel')});

    const disposable=randomBytes(18).toString('base64url');
    await page.getByLabel('Password (at least 8 characters)',{exact:true}).fill(disposable);
    await page.getByLabel('Confirm password',{exact:true}).fill(disposable);
    await page.getByRole('button',{name:'Create account',exact:true}).click();
    await page.getByRole('heading',{name:/What grade are you studying/i}).waitFor({timeout:20000});
    await page.getByRole('button',{name:'Skip setup',exact:true}).click();
    await page.getByRole('heading',{name:/Make room for understanding/i}).waitFor({timeout:20000});
    await page.getByRole('button',{name:'Lock',exact:true}).click();
    const unlock=page.locator('.vault-unlock');
    await unlock.getByRole('heading',{name:'Unlock selected profile',exact:true}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='local-profile-unlock'),{page,locator:page.locator('.vault-panel')});
    await context.close();
  });
}

async function studentScreens(){
  const actor=state.actors.student,page=actor.page;
  await step('student home and classes',async()=>{
    await reloadActor(actor);
    await nav(actor,'home');
    await page.locator('#community-main h1').first().waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='student-home'),{page});
    await page.setViewportSize(mobileViewport);
    await page.locator('#community-main h1').first().waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='student-home-mobile'),{page});
    await page.setViewportSize(viewport);
    await nav(actor,'classes');
    await page.getByRole('heading',{name:/Your classes|Classes/i}).first().waitFor();
    await shot(screenshotSpecs.find(spec=>spec.id==='student-classes'),{page});
    await page.getByRole('button',{name:'Open class',exact:true}).first().click();
    await page.getByRole('heading',{name:'QA Biology II',exact:true}).last().waitFor();
    await page.getByRole('heading',{name:'Classmates',exact:true}).waitFor();
    await shot(screenshotSpecs.find(spec=>spec.id==='student-class-detail'),{page});
  });

  await step('student schedule',async()=>{
    await nav(actor,'schedule');
    await page.getByRole('heading',{name:/Now \/ Next/i}).first().waitFor();
    await shot(screenshotSpecs.find(spec=>spec.id==='student-schedule'),{page});
  });

  await step('student study set and practice quiz',async()=>{
    await nav(actor,'sets');
    await page.getByRole('heading',{name:'Study sets',exact:true}).waitFor();
    await shot(screenshotSpecs.find(spec=>spec.id==='student-sets'),{page});
    const card=page.locator('article.community-card').filter({hasText:'QA Cell transport vocabulary'}).first();
    await card.getByRole('button',{name:'Quiz practice',exact:true}).click();
    const region=page.getByRole('region',{name:'Practice quiz'});
    await region.waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='student-practice-questions'),{page,locator:region});
    await fillVisibleQuestions(page,region,state.publishedSet.cards);
    await region.getByRole('button',{name:'Submit answers',exact:true}).click();
    const report=page.getByRole('status',{name:'Practice report'});
    await report.waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='student-practice-result'),{page,locator:report});
  });

  await step('student past-test markers',async()=>{
    await page.reload({waitUntil:'domcontentloaded'});
    await nav(actor,'sets');
    const card=page.locator('article.community-card').filter({hasText:'QA Cell transport vocabulary'}).first();
    await card.waitFor();
    const details=card.locator('details').filter({hasText:'Past-test reports'}).first();
    await details.locator('summary').click();
    await details.getByText(/student reports/i).first().waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='student-test-markers'),{page,locator:details});
  });
}

async function studentPeerFlow(){
  const student=state.actors.student,peer=state.actors.peer;
  const studentPage=student.page,peerPage=peer.page;

  await step('peer invitation through student UI',async()=>{
    await nav(student,'peers');
    await studentPage.getByRole('heading',{name:/Peers and practice/i}).waitFor();
    await studentPage.getByLabel(/Classmate.s exact username/i).fill(accounts.peer.username);
    await studentPage.getByRole('button',{name:'Send invitation',exact:true}).click();
    await studentPage.getByText(/Invitation sent\. Waiting for their response/i).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='student-peer-invite'),{page:studentPage});
  });

  await step('peer accepts and chats through peer UI',async()=>{
    await reloadActor(peer);
    await nav(peer,'peers');
    await peerPage.getByRole('heading',{name:/Peers and practice/i}).waitFor();
    await peerPage.getByText(/Would like to connect with you/i).waitFor({timeout:15000});
    await peerPage.getByRole('button',{name:'Accept',exact:true}).first().click();
    await peerPage.getByRole('button',{name:/Message QA Ana Lee/}).waitFor({timeout:15000});
  });

  await step('two-sided actual chat through UI',async()=>{
    await reloadActor(student);
    await nav(student,'peers');
    await studentPage.getByRole('button',{name:'Message QA Marcus Chen',exact:true}).click();
    await studentPage.getByRole('heading',{name:'Conversation with QA Marcus Chen',exact:true}).waitFor({timeout:15000});
    await studentPage.getByLabel('Write a message',{exact:true}).fill('QA synthetic chat: Want to review cell transport before Friday?');
    await studentPage.getByRole('button',{name:'Send message',exact:true}).click();
    await studentPage.getByText('QA synthetic chat: Want to review cell transport before Friday?',{exact:true}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='student-chat-student-view'),{page:studentPage});

    await peerPage.getByRole('button',{name:'Message QA Ana Lee',exact:true}).click();
    await peerPage.getByRole('heading',{name:'Conversation with QA Ana Lee',exact:true}).waitFor({timeout:15000});
    await peerPage.getByText('QA synthetic chat: Want to review cell transport before Friday?',{exact:true}).waitFor({timeout:15000});
    await peerPage.getByLabel('Write a message',{exact:true}).fill('QA synthetic chat: Yes—osmosis is the tricky one. Meet after third period?');
    await peerPage.getByRole('button',{name:'Send message',exact:true}).click();
    await peerPage.getByText(/osmosis is the tricky one/i).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='student-chat-peer-view'),{page:peerPage});

    await reloadActor(student);
    await nav(student,'peers');
    await studentPage.getByRole('button',{name:'Message QA Marcus Chen',exact:true}).click();
    await studentPage.getByText(/osmosis is the tricky one/i).waitFor({timeout:15000});
  });
}

async function challengeFlow(){
  const student=state.actors.student,peer=state.actors.peer;
  const studentPage=student.page,peerPage=peer.page;
  const challengeCard=located=>located.locator('article.community-card').filter({hasText:'QA Cell transport vocabulary'}).filter({hasText:/challenged/}).first();

  await step('student creates challenge through UI',async()=>{
    await nav(student,'sets');
    await studentPage.getByRole('heading',{name:'Peer challenges',exact:true}).waitFor();
    const form=studentPage.locator('form[aria-label="Create a peer challenge"]');
    await form.waitFor({timeout:15000});
    await form.locator('select').first().selectOption(state.publishedSet.id);
    await form.getByLabel(/Classmate username for this challenge/i).fill(accounts.peer.username);
    await form.locator('input[type="number"]').fill('3');
    await form.getByRole('button',{name:'Send challenge',exact:true}).click();
    await studentPage.getByText(/Challenge sent\. This is not a live match/i).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='student-challenge-invite'),{page:studentPage});
  });

  await step('peer accepts challenge through UI',async()=>{
    await reloadActor(peer);
    await nav(peer,'sets');
    await peerPage.getByRole('heading',{name:'Peer challenges',exact:true}).waitFor();
    const card=challengeCard(peerPage);
    await card.getByText('pending',{exact:true}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='student-challenge-incoming-peer'),{page:peerPage,locator:card});
    await card.getByRole('button',{name:'Accept challenge',exact:true}).click();
    await card.getByText('active',{exact:true}).waitFor({timeout:15000});
  });

  await step('student active challenge and answer questions',async()=>{
    await reloadActor(student);
    await nav(student,'sets');
    await studentPage.getByRole('heading',{name:'Peer challenges',exact:true}).waitFor();
    const card=challengeCard(studentPage);
    await card.getByText('active',{exact:true}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='student-challenge-active'),{page:studentPage,locator:card});
    await card.getByRole('button',{name:'Answer challenge',exact:true}).click();
    const region=studentPage.getByRole('region',{name:'Challenge questions'});
    await region.waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='student-challenge-questions'),{page:studentPage,locator:region});
    await fillVisibleQuestions(studentPage,region,state.publishedSet.cards);
    await region.getByRole('button',{name:'Submit answers',exact:true}).click();
    const report=studentPage.getByRole('status',{name:'Challenge report'});
    await report.waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='student-challenge-waiting'),{page:studentPage,locator:report});
  });

  await step('peer answers and student sees completed result',async()=>{
    await reloadActor(peer);
    await nav(peer,'sets');
    await peerPage.getByRole('heading',{name:'Peer challenges',exact:true}).waitFor();
    const peerCard=challengeCard(peerPage);
    await peerCard.getByRole('button',{name:'Answer challenge',exact:true}).click();
    const region=peerPage.getByRole('region',{name:'Challenge questions'});
    await region.waitFor({timeout:15000});
    await fillVisibleQuestions(peerPage,region,state.publishedSet.cards);
    await region.getByRole('button',{name:'Submit answers',exact:true}).click();
    await peerPage.getByRole('status',{name:'Challenge report'}).waitFor({timeout:15000});

    await reloadActor(student);
    await nav(student,'sets');
    await studentPage.getByRole('heading',{name:'Peer challenges',exact:true}).waitFor();
    const card=challengeCard(studentPage);
    await card.getByText('completed',{exact:true}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='student-challenge-completed'),{page:studentPage,locator:card});
  });
}

async function studentRemainder(){
  const student=state.actors.student,page=student.page;
  await step('student leaderboard',async()=>{
    await nav(student,'peers');
    await page.getByRole('heading',{name:'Class practice leaderboard',exact:true}).waitFor({timeout:15000});
    const board=page.locator('.community-card').filter({has:page.getByRole('heading',{name:'Class practice leaderboard'})}).first();
    await page.getByRole('table').waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='student-leaderboard'),{page,locator:board});
    // Access is captured before any blocking action. This run deliberately does not block.
  });

  await step('student assignments and settings',async()=>{
    await nav(student,'homework');
    await page.getByRole('heading',{name:/Homework|Assignments/i}).first().waitFor();
    await page.getByText('QA Cell transport lab',{exact:true}).first().waitFor();
    await shot(screenshotSpecs.find(spec=>spec.id==='student-assignments'),{page});
    await nav(student,'settings');
    await page.getByRole('heading',{name:/My account|Account settings|Settings/i}).first().waitFor();
    await notificationSection(student);
    await shot(screenshotSpecs.find(spec=>spec.id==='student-settings'),{page});
    await captureNotifications(student,'student-notifications');
  });
}

async function studentBlocking(){
  const student=state.actors.student,page=student.page;
  // Deliberately last: blocking revokes the connection and chat/invite access,
  // so every chat, challenge and other portal screenshot must already exist.
  await step('student peer blocking after all other states',async()=>{
    await reloadActor(student);
    await nav(student,'peers');
    await page.getByRole('heading',{name:/Peers and practice/i}).waitFor({timeout:15000});
    await page.getByRole('button',{name:'Message QA Marcus Chen',exact:true}).click();
    await page.getByRole('heading',{name:'Conversation with QA Marcus Chen',exact:true}).waitFor({timeout:15000});
    await page.getByRole('button',{name:'Block QA Marcus Chen',exact:true}).click();
    await page.getByText(/This removes your connection and stops messages and invitations both ways/i).waitFor({timeout:15000});
    await page.getByRole('button',{name:'Yes, block QA Marcus Chen',exact:true}).click();
    await page.getByText('QA Marcus Chen is blocked. Messages and invitations are stopped both ways.',{exact:true}).waitFor({timeout:15000});
    const blocked=page.locator('.community-card').filter({has:page.getByRole('heading',{name:'Blocked',exact:true})}).first();
    await blocked.getByText('QA Marcus Chen',{exact:true}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='student-peer-blocking'),{page});
  });
}

async function seedMessageReport(){
  const student=state.actors.student,peer=state.actors.peer;
  const thread=await api(student,`/messages/${peer.user.id}`);
  const fromPeer=thread.items.filter(item=>!item.fromMe).at(-1);
  assert.ok(fromPeer,'peer reply was not stored');
  state.messageReport=await api(student,'/reports',{
    kind:'message',sourceId:fromPeer.id,reason:'other',
    details:'Synthetic QA fixture report for moderation evidence. No real person or message is involved.'
  });
}

async function teacherScreens(){
  const teacher=state.actors.teacher,page=teacher.page;
  await step('teacher home and classes',async()=>{
    await reloadActor(teacher);
    await nav(teacher,'home');
    await page.locator('#community-main h1').first().waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='teacher-home'),{page});
    await nav(teacher,'classes');
    await page.getByRole('heading',{name:/Your sections|Classes/i}).first().waitFor();
    await shot(screenshotSpecs.find(spec=>spec.id==='teacher-classes'),{page});
    await page.getByRole('button',{name:'Manage section',exact:true}).first().click();
    await page.getByRole('heading',{name:'QA Biology II',exact:true}).last().waitFor();
    await page.getByRole('heading',{name:'Roster',exact:true}).waitFor();
    await shot(screenshotSpecs.find(spec=>spec.id==='teacher-class-detail'),{page});
    const postsCard=page.locator('.community-card').filter({has:page.getByRole('heading',{name:'Class posts',exact:true})}).first();
    await postsCard.getByText('QA lab safety reminder',{exact:true}).waitFor();
    await shot(screenshotSpecs.find(spec=>spec.id==='teacher-class-posts'),{page,locator:postsCard});
    const roster=page.locator('.community-card').filter({has:page.getByRole('heading',{name:'Roster',exact:true})}).first();
    await roster.getByText('Pending requests (1)',{exact:true}).waitFor();
    await shot(screenshotSpecs.find(spec=>spec.id==='teacher-roster'),{page,locator:roster});
  });

  await step('teacher study sets and draft review',async()=>{
    await nav(teacher,'sets');
    await page.getByRole('heading',{name:'Study sets',exact:true}).waitFor();
    await page.getByText('QA Photosynthesis draft',{exact:true}).waitFor();
    await page.getByText('QA Cell transport vocabulary',{exact:true}).waitFor();
    await shot(screenshotSpecs.find(spec=>spec.id==='teacher-sets'),{page});
    const draft=page.locator('article.community-card').filter({hasText:'QA Photosynthesis draft'}).first();
    await draft.getByRole('button',{name:'Edit',exact:true}).click();
    const form=page.getByRole('form',{name:'Edit study set'});
    await form.waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='teacher-set-review'),{page,locator:form});
  });

  await step('teacher assignment feedback and progress',async()=>{
    await nav(teacher,'homework');
    await page.getByRole('heading',{name:/Homework|Assignments/i}).first().waitFor();
    await page.getByRole('button',{name:/Review submissions for QA Cell transport lab/i}).click();
    await page.getByText('Student status and submissions',{exact:true}).waitFor({timeout:15000});
    await page.getByText(/Synthetic QA feedback: clear contrast/i).first().waitFor();
    const reviewCard=page.getByRole('heading',{name:'Student status and submissions',exact:true})
      .locator('xpath=ancestor::div[contains(@class,"community-card")][1]');
    await shot(screenshotSpecs.find(spec=>spec.id==='teacher-homework-review'),{page,locator:reviewCard});
    await nav(teacher,'progress');
    await page.getByRole('heading',{name:'Class progress',exact:true}).waitFor();
    await page.getByLabel('Class to review',{exact:true}).selectOption(state.room.id);
    await page.getByText('QA Ana Lee',{exact:true}).first().waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='teacher-progress'),{page});
  });

  await step('teacher moderation and settings',async()=>{
    await nav(teacher,'moderation');
    await page.getByRole('heading',{name:/Reports\s*&\s*support/i}).waitFor();
    await page.getByRole('heading',{name:'Reported message',exact:true}).waitFor({timeout:15000});
    await page.getByRole('button',{name:'Review report',exact:true}).first().click();
    await page.getByRole('heading',{name:'Reported evidence',exact:true}).waitFor({timeout:15000});
    await page.getByText(/Synthetic QA fixture report for moderation evidence/i).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='teacher-moderation'),{page});
    await nav(teacher,'settings');
    await page.getByRole('heading',{name:/My account|Account settings|Settings/i}).first().waitFor();
    await notificationSection(teacher);
    await shot(screenshotSpecs.find(spec=>spec.id==='teacher-settings'),{page});
    await captureNotifications(teacher,'teacher-notifications');
  });
}

async function parentScreens(){
  const parent=state.actors.parent,page=parent.page;
  await step('parent home and family work',async()=>{
    await reloadActor(parent);
    await nav(parent,'home');
    await page.locator('#community-main h1').first().waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='parent-home'),{page});
    await nav(parent,'family');
    await page.getByRole('heading',{name:/Family homework|Family/i}).first().waitFor();
    await page.getByText('QA Cell transport lab',{exact:true}).first().waitFor({timeout:15000});
    await page.getByText(/Synthetic QA feedback: clear contrast/i).first().waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='parent-family-child-work'),{page});
  });

  await step('parent permitted quiz',async()=>{
    await page.getByRole('button',{name:/Open quiz: QA Cell transport vocabulary/i}).click();
    const form=page.getByRole('form',{name:/Parent quiz for QA Cell transport vocabulary/i});
    await form.waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='parent-quiz-questions'),{page,locator:form});
    const inputs=form.locator('input');
    assert.equal(await inputs.count(),state.publishedSet.cards.length);
    for(let index=0;index<state.publishedSet.cards.length;index++){
      await inputs.nth(index).fill(state.publishedSet.cards[index].answer);
    }
    await form.getByRole('button',{name:'Check quiz answers',exact:true}).click();
    await form.getByText(/Quiz score:/i).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='parent-quiz-result'),{page,locator:form});
  });

  await step('parent settings',async()=>{
    await nav(parent,'settings');
    await page.getByRole('heading',{name:/My account|Account settings|Settings/i}).first().waitFor();
    await notificationSection(parent);
    await shot(screenshotSpecs.find(spec=>spec.id==='parent-settings'),{page});
    await captureNotifications(parent,'parent-notifications','parent-notifications-attention');
  });
}

async function adminScreens(){
  const admin=state.actors.admin,page=admin.page;
  await step('principal overview and approvals',async()=>{
    await reloadActor(admin);
    await nav(admin,'home');
    await page.locator('#community-main h1').first().waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='admin-home'),{page});
    await nav(admin,'admin');
    await page.getByRole('heading',{name:/School overview/i}).first().waitFor();
    await page.getByRole('heading',{name:'Teaching activity',exact:true}).waitFor();
    await shot(screenshotSpecs.find(spec=>spec.id==='admin-school-overview'),{page});
    const approvals=page.locator('.community-card').filter({has:page.getByRole('heading',{name:'Account approvals',exact:true})}).first();
    await approvals.getByText('QA Riley Park',{exact:true}).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='admin-approvals'),{page,locator:approvals});
  });

  await step('principal moderation',async()=>{
    await nav(admin,'moderation');
    await page.getByRole('heading',{name:/Reports\s*&\s*support/i}).waitFor();
    await page.getByRole('heading',{name:'Reported message',exact:true}).waitFor({timeout:15000});
    await page.getByRole('button',{name:'Review report',exact:true}).first().click();
    await page.getByRole('heading',{name:'Reported evidence',exact:true}).waitFor({timeout:15000});
    await page.getByText(/Synthetic QA fixture report for moderation evidence/i).waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='admin-moderation'),{page});
  });

  await step('principal family approvals and settings',async()=>{
    await nav(admin,'family');
    await page.getByRole('heading',{name:'Family link requests',exact:true}).waitFor();
    await page.getByLabel('Link status',{exact:true}).selectOption('approved');
    await page.getByText('QA Ana Lee',{exact:true}).first().waitFor({timeout:15000});
    await shot(screenshotSpecs.find(spec=>spec.id==='admin-family-requests'),{page});
    await nav(admin,'settings');
    await page.getByRole('heading',{name:/My account|Account settings|Settings/i}).first().waitFor();
    await notificationSection(admin);
    await shot(screenshotSpecs.find(spec=>spec.id==='admin-settings'),{page});
    await captureNotifications(admin,'admin-notifications');
  });
}

function buildCoverage(){
  const features=featureSpecs.map(spec=>{
    const entry={role:spec.role,feature:spec.feature,label:spec.label,status:spec.status||'missing',screenshots:spec.screenshots};
    if(spec.status){
      entry.screenshots=[];
      entry.notes=spec.notes;
    }else{
      const captured=spec.screenshots.filter(id=>state.shots.has(id));
      entry.status=captured.length===spec.screenshots.length&&captured.length>0?'captured':captured.length?'partial':spec.optional?'pending':'missing';
      if(spec.notes)entry.notes=spec.notes;
      if(captured.length!==spec.screenshots.length){
        entry.missingScreenshots=spec.screenshots.filter(id=>!state.shots.has(id));
      }
    }
    return entry;
  });
  const byStatus=status=>features.filter(feature=>feature.status===status);
  return {
    schemaVersion:1,
    app:'study-desk',
    fixture:'synthetic',
    note:'Feature coverage is independent of screenshot count. Screenshots may serve more than one feature.',
    summary:{
      screenshots:state.manifest.length,
      featuresTotal:features.length,
      featuresCaptured:byStatus('captured').length,
      featuresPartial:byStatus('partial').length,
      featuresMissing:byStatus('missing').length,
      featuresPending:byStatus('pending').length,
      featuresUntested:byStatus('untested').length,
      missingFeatures:byStatus('missing').map(feature=>feature.feature),
      partialFeatures:byStatus('partial').map(feature=>feature.feature)
    },
    features
  };
}

function buildManifest(){
  const roleCounts={};
  for(const entry of state.manifest)roleCounts[entry.role]=(roleCounts[entry.role]||0)+1;
  return {
    schemaVersion:1,
    app:'study-desk',
    fixture:'synthetic',
    note:'Synthetic QA fixtures only. No production accounts, credentials, recovery codes or external notifications are used.',
    screenshotCount:state.manifest.length,
    countsByRole:roleCounts,
    screenshots:state.manifest
  };
}

async function main(){
  await mkdir(evidenceDir,{recursive:true});
  await rm(screenshotsDir,{recursive:true,force:true});
  await mkdir(screenshotsDir,{recursive:true});
  state.dbDir=await mkdtemp(join(evidenceDir,'.fixture-db-'));
  const dbPath=join(state.dbDir,'gallery.sqlite');
  state.app=createCommunityApp({dbPath,staticDir,registrationOpen:true});
  state.app.server.listen(0,'127.0.0.1');
  await once(state.app.server,'listening');
  state.base=`http://127.0.0.1:${state.app.server.address().port}`;
  log('LOCAL',state.base,'STATIC',staticDir);

  createFixtureUsers();
  state.browser=await chromium.launch({headless:!args.has('headed')});

  // API-only actors are used for setup that does not need a screenshot.
  state.actors.teacher=await signInThroughUi('teacher');
  state.actors.student=await signInThroughUi('student');
  state.actors.peer=await signInThroughUi('peer');
  state.actors.parent=await signInThroughUi('parent');
  state.actors.admin=await signInThroughUi('admin');
  state.actors.pending=await apiSignIn('pending');
  for(const [key,actor] of Object.entries(state.actors))actor.record=state.fixtures[key];

  await seedCommunity();

  await captureSignedOut();
  await captureLocal();
  await studentScreens();
  await studentPeerFlow();
  await seedMessageReport();
  await challengeFlow();
  await studentRemainder();
  await teacherScreens();
  await parentScreens();
  await adminScreens();
  await studentBlocking();
}

let fatal=null;
try{
  await main();
}catch(error){
  fatal=msgOf(error);
  console.error('FATAL',fatal);
  console.error(error?.stack||error);
}finally{
  try{await state.browser?.close();}catch{}
  try{await state.app?.close();}catch{}
  try{if(state.dbDir)await rm(state.dbDir,{recursive:true,force:true});}catch{}
  try{
    const coverage=buildCoverage();
    const manifest=buildManifest();
    await writeJson(join(evidenceDir,'manifest.json'),manifest);
    await writeJson(join(evidenceDir,'coverage.json'),coverage);
    if(runCoverageInRepo)await writeJson(resolve(repoRoot,'scripts/gallery-coverage.json'),coverage);
    await writeJson(join(evidenceDir,'run-report.json'),{
      fatal,
      failures:state.failures,
      pageErrors:[...new Set(state.pageErrors)],
      blockedExternalOrigins:[...state.blockedExternal].sort(),
      screenshotCount:manifest.screenshotCount,
      summary:coverage.summary
    });
    log('EVIDENCE',evidenceDir);
    log('SCREENSHOTS',manifest.screenshotCount,'FEATURES',`${coverage.summary.featuresCaptured}/${coverage.summary.featuresTotal} captured`);
    if(state.failures.length)console.error('FAILURES',JSON.stringify(state.failures,null,2));
    if(fatal)console.error('FATAL',fatal);
  }catch(error){
    console.error('Could not write evidence:',msgOf(error));
    process.exitCode=1;
  }
}
if(fatal||state.failures.length)process.exitCode=1;
