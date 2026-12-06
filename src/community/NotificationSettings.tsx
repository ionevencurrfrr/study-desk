import {useEffect,useState,type FormEvent} from 'react';
import type {Viewer} from './api';
import {AttentionPanel} from './AttentionPanel';
import {
 EASTERN_TIME_ZONE,
 PUSH_TIME_MAX,
 PUSH_TIME_MIN,
 getCurrentSubscription,
 getPushConfig,
 getPushPreferences,
 isIOS,
 isStandalone,
 pushSupport,
 refreshSubscriptionRegistration,
 savePushPreferences,
 subscribeCurrentBrowser,
 unsubscribeCurrentBrowser,
 validPushTime,
 type PushConfig,
 type PushPreferences
} from './push-client';

function messageOf(error:unknown,fallback:string){
 return error instanceof Error&&error.message?error.message:fallback;
}

function currentPermission():NotificationPermission{
 try{return window.Notification?.permission??'default';}catch{return 'default';}
}

export interface NotificationSettingsProps{role?:Viewer['role'];user?:Pick<Viewer,'role'>}

export function NotificationSettings({role,user}:NotificationSettingsProps={}){
 const viewerRole=role??user?.role??'student';
 const extraHelpAllowed=viewerRole==='student'||viewerRole==='teacher';
 const overdueLabel=viewerRole==='parent'?'Linked child homework that needs checking':viewerRole==='teacher'?'Class submissions that need follow-up':'Work that needs checking';
 const [config,setConfig]=useState<PushConfig|null>(null);
 const [prefs,setPrefs]=useState<PushPreferences|null>(null);
 const [savedPrefs,setSavedPrefs]=useState<PushPreferences|null>(null);
 const [subscribed,setSubscribed]=useState(false);
 const [permission,setPermission]=useState<NotificationPermission>(()=>currentPermission());
 const [loading,setLoading]=useState(true);
 const [busyAction,setBusyAction]=useState<'on'|'off'|'save'|null>(null);
 const [error,setError]=useState('');
 const [message,setMessage]=useState('');
 const [attempt,setAttempt]=useState(0);
 const busy=busyAction!==null;
 const support=pushSupport();
 const ios=isIOS();
 const standalone=isStandalone();
 const iosNeedsInstall=ios&&!standalone;
 const configured=config?.configured===true&&config.publicKey.trim().length>0;
 const hasReminderType=prefs?.homework===true||prefs?.study===true||prefs?.overdue===true||(extraHelpAllowed&&prefs?.extraHelp===true);
 const savedHasReminderType=savedPrefs?.homework===true||savedPrefs?.study===true||savedPrefs?.overdue===true||(extraHelpAllowed&&savedPrefs?.extraHelp===true);
 const isOn=configured&&support.supported&&permission==='granted'&&subscribed&&savedPrefs?.enabled===true&&savedHasReminderType;
 const stalePreference=configured&&savedPrefs?.enabled===true&&!subscribed;
 const showOffButton=subscribed||savedPrefs?.enabled===true;
 const canTurnOn=!loading&&!busy&&configured&&support.supported&&!iosNeedsInstall&&permission!=='denied'&&prefs!==null&&hasReminderType;

 useEffect(()=>{
  let alive=true;
  setLoading(true);
  setError('');
  setMessage('');
  Promise.allSettled([getPushConfig(),getPushPreferences(),getCurrentSubscription()]).then(async ([configResult,prefsResult,subscriptionResult])=>{
   const issues:string[]=[];
   if(configResult.status==='fulfilled')setConfig(configResult.value);
   else{setConfig(null);issues.push(messageOf(configResult.reason,'Could not check notification setup on this server.'));}
   if(prefsResult.status==='fulfilled'){setPrefs(prefsResult.value.item);setSavedPrefs(prefsResult.value.item);}
   else issues.push(messageOf(prefsResult.reason,'Could not load your reminder choices.'));
   let subscriptionExists=subscriptionResult.status==='fulfilled'&&Boolean(subscriptionResult.value);

   const configReady=configResult.status==='fulfilled'&&configResult.value.configured===true&&configResult.value.publicKey.trim().length>0;
   const loadedPrefs=prefsResult.status==='fulfilled'?prefsResult.value.item:null;
   const permissionReady=currentPermission()==='granted';
   const iosBlocked=isIOS()&&!isStandalone();
   if(configReady&&loadedPrefs?.enabled&&subscriptionExists&&permissionReady&&!iosBlocked){
    try{
     const refreshed=await refreshSubscriptionRegistration();
     subscriptionExists=Boolean(refreshed);
    }catch{
     subscriptionExists=false;
     issues.push('This browser has a saved subscription, but it could not be reconnected to this sign-in. Turn on notifications to reconnect it.');
    }
   }

   if(!alive)return;
   setSubscribed(subscriptionExists);
   setPermission(currentPermission());
   setError(issues[0]??'');
   setLoading(false);
  });
  return()=>{alive=false;};
 },[attempt]);

 useEffect(()=>{
  const sync=()=>{
   if(document.visibilityState!=='visible'||busy)return;
   setPermission(currentPermission());
   void getCurrentSubscription().then(subscription=>setSubscribed(Boolean(subscription))).catch(()=>{});
  };
  document.addEventListener('visibilitychange',sync);
  return()=>document.removeEventListener('visibilitychange',sync);
 },[busy]);

 async function turnOn(){
  if(!canTurnOn||!config||!prefs)return;
  setBusyAction('on');
  setError('');
  setMessage('');
  let createdSubscription=false;
  try{
   await subscribeCurrentBrowser(config.publicKey);
   createdSubscription=true;
   const saved=await savePushPreferences({enabled:true,homework:prefs.homework,study:prefs.study,overdue:prefs.overdue,extraHelp:extraHelpAllowed?prefs.extraHelp:false,time:prefs.time,timezone:EASTERN_TIME_ZONE});
   setPrefs(saved);
   setSavedPrefs(saved);
   setSubscribed(true);
   setPermission(currentPermission());
   setMessage('Setup is complete for this browser. Delivery is not verified here; a real notification is the only confirmation.');
  }catch(caught){
   setError(messageOf(caught,'Could not turn on notifications. Nothing was changed if setup did not finish.'));
   if(createdSubscription){
    try{await unsubscribeCurrentBrowser();}catch{/* Keep the original setup error. */}
    setSubscribed(Boolean(await getCurrentSubscription().catch(()=>null)));
   }
  }finally{
   setBusyAction(null);
  }
 }

 async function turnOff(){
  if(busy)return;
  setBusyAction('off');
  setError('');
  setMessage('');
  try{
   await unsubscribeCurrentBrowser();
   setSubscribed(false);
   const disabled=prefs?{...prefs,enabled:false}:prefs;
   setPrefs(disabled);
   setSavedPrefs(disabled);
   setPermission(currentPermission());
   setMessage('Notifications are off for this browser, and your saved account preference is off.');
  }catch(caught){
   setError(messageOf(caught,'Could not finish turning notifications off on every device. Try again.'));
   setSubscribed(Boolean(await getCurrentSubscription().catch(()=>null)));
  }finally{
   setBusyAction(null);
  }
 }

 async function saveChoices(event:FormEvent){
  event.preventDefault();
  if(!prefs||busy)return;
  setError('');
  setMessage('');
  if(!validPushTime(prefs.time)){
   setError('Choose a reminder time between 7:00 AM and 9:00 PM Eastern Time.');
   return;
  }
  setBusyAction('save');
  try{
   const saved=await savePushPreferences({...prefs,extraHelp:extraHelpAllowed?prefs.extraHelp:false,timezone:EASTERN_TIME_ZONE});
   setPrefs(saved);
   setSavedPrefs(saved);
   setMessage('Reminder choices saved. They take effect only while this browser has an active subscription.');
  }catch(caught){
   setError(messageOf(caught,'Reminder choices could not be saved. Please try again.'));
  }finally{
   setBusyAction(null);
  }
 }

 return <section className="community-panel" aria-labelledby="notification-settings-title">
  <header>
   <p className="community-eyebrow">OPTIONAL PHONE REMINDERS</p>
   <h1 id="notification-settings-title">Notifications</h1>
   <p className="community-muted">Notifications are optional. Nothing is requested until you press the button below. A reminder time alone does not send anything.</p>
  </header>

  {loading&&<p role="status">Checking this browser’s notification support…</p>}
  {error&&<p className="community-error" role="alert">{error}</p>}
  {message&&<p role="status">{message}</p>}

  <AttentionPanel key={viewerRole}/>
  <section className="community-card">
   <h2>This browser</h2>

   {!support.supported&&support.reason==='insecure'&&<div className="community-notice">
    <strong>Notifications need an HTTPS page.</strong>
    <p>Open the secure address for StuddyBuddy, not a plain <code>http://</code> link, then try again.</p>
   </div>}
   {!support.supported&&support.reason==='browser'&&<div className="community-notice">
    <strong>This browser can’t subscribe to notifications.</strong>
    <p>Use a current Safari, Chrome or Firefox. On an iPhone, use Safari 16.4 or later and open the installed Home Screen app.</p>
   </div>}

   {config&&!configured&&<div className="community-notice">
    <strong>Notifications are not set up on this server.</strong>
    <p>{config.notice||'No Web Push keys are available, so no reminder can be delivered.'}</p>
    <p>Nothing will be sent from this screen, and no permission prompt will appear.</p>
   </div>}

   {iosNeedsInstall&&<div className="community-notice">
    <strong>Use the installed Home Screen app on iPhone.</strong>
    <p>iPhone notifications do not work from a Safari tab. Follow the Add to Home Screen steps below, then open the installed app and choose Allow.</p>
   </div>}

   {permission==='denied'&&support.supported&&<div className="community-notice">
    <strong>Notifications are blocked for this site.</strong>
    <p>On iPhone, open <strong>Settings → Notifications → StuddyBuddy → Allow Notifications</strong>. On other browsers, allow notifications for this site in the address-bar or site settings. If StuddyBuddy is missing from iPhone Settings, remove the Home Screen app and add it again.</p>
   </div>}

   {prefs&&!hasReminderType&&<div className="community-notice" role="status">
    <strong>Choose at least one reminder type.</strong>
    <p>All reminder types are off, so no reminder can be delivered. Select one below before turning on notifications.</p>
   </div>}

   {isOn&&<p role="status"><span className="community-badge">On for this browser</span>{' '}This browser has permission and an active push subscription. Reminders still depend on the server and your saved choices.</p>}
   {stalePreference&&!loading&&<div className="community-notice" role="status">
    <strong>Your account preference says reminders are on, but this browser is not active for this sign-in.</strong>
    <p>Nothing is delivered here until you turn on notifications on this device.</p>
   </div>}

   <div className="community-actions">
    {!isOn&&<button className="primary" disabled={!canTurnOn} onClick={()=>void turnOn()}>{busyAction==='on'?'Setting up…':'Turn on notifications'}</button>}
    {showOffButton&&<button className="secondary" disabled={busy} onClick={()=>void turnOff()}>{busyAction==='off'?'Turning off…':'Turn off notifications'}</button>}
    <button className="quiet" disabled={loading||busy} onClick={()=>setAttempt(value=>value+1)}>Check this phone again</button>
   </div>

   <p className="community-muted">On a shared device, turn notifications off before you sign out. Signing out stops server delivery for this sign-in, but the browser-level subscription can remain.</p>
   <p className="community-muted">This screen can confirm browser permission and a push subscription request. It cannot prove delivery; on iPhone, a notification received on the phone is the only confirmation.</p>
  </section>

  <section className="community-card">
   <h2>On an iPhone</h2>
   {ios&&<p>{standalone?'You’re using the installed Home Screen app.':'You’re viewing this in a browser tab. Notifications work only in the installed Home Screen app.'}</p>}
   <p><strong>iPhone delivery requires all three:</strong> an HTTPS address, the installed Home Screen app, and notification permission. Without any one of them, nothing is delivered.</p>
   <details open={iosNeedsInstall}>
    <summary>Add to Home Screen and allow notifications</summary>
    <ol>
     <li>Open this site in <strong>Safari</strong> on your iPhone (iOS 16.4 or later).</li>
     <li>Tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>.</li>
     <li>Open <strong>StuddyBuddy</strong> from the new Home Screen icon, not from a Safari tab.</li>
     <li>Tap <strong>Turn on notifications</strong>, then choose <strong>Allow</strong>.</li>
    </ol>
   </details>
   <p className="community-muted">You can turn notifications off later here, or in iPhone Settings. This setup remains unverified until a real notification arrives on the phone.</p>
  </section>

  {prefs&&<section className="community-card">
   <h2>Reminder choices</h2>
   <form onSubmit={saveChoices} noValidate>
    <label className="community-check"><input id="notification-homework" type="checkbox" checked={prefs.homework} onChange={event=>setPrefs({...prefs,homework:event.target.checked})}/>Homework due tomorrow</label>
    <label className="community-check"><input id="notification-study" type="checkbox" checked={prefs.study} onChange={event=>setPrefs({...prefs,study:event.target.checked})}/>Study reminder</label>
    <label className="community-check"><input id="notification-overdue" type="checkbox" checked={prefs.overdue} onChange={event=>setPrefs({...prefs,overdue:event.target.checked})}/>{overdueLabel}</label>
    {extraHelpAllowed&&<>
     <label className="community-check"><input id="notification-extra-help" type="checkbox" checked={prefs.extraHelp} onChange={event=>setPrefs({...prefs,extraHelp:event.target.checked})}/>Extra help updates</label>
     <p className="community-muted">Extra help updates arrive during the school day (7:00 AM–9:00 PM Eastern), separately from the daily digest time. The preview stays generic; details remain inside the app.</p>
    </>}
    <label htmlFor="notification-time">Reminder time (Eastern)</label>
    <input id="notification-time" type="time" min={PUSH_TIME_MIN} max={PUSH_TIME_MAX} step={60} value={prefs.time} onChange={event=>setPrefs({...prefs,time:event.target.value})}/>
    <p className="community-muted">Choose a time from 7:00 AM to 9:00 PM Eastern Time ({EASTERN_TIME_ZONE}). Eastern time adjusts for daylight saving.</p>
    <button className="primary" type="submit" disabled={busy}>{busyAction==='save'?'Saving…':'Save reminder choices'}</button>
   </form>
   <p className="community-muted">Homework, study and overdue choices combine into at most one daily digest. Extra help updates are sent separately when an eligible notice arrives. Notification previews stay generic; homework details and names remain inside the app.</p>
   <p className="community-muted">These choices describe whether and when reminders may be sent. They do not schedule a notification on this device by themselves; extra help updates can arrive during the school day.</p>
  </section>}
 </section>;
}
