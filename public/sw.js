'use strict';

const NOTIFICATION_TITLE='StuddyBuddy';
const EXTRA_HELP_TITLE='Extra help update';
const GENERIC_STUDY_BODY='A study reminder is ready. Open StuddyBuddy to see what’s next.';
const GENERIC_HOMEWORK_BODY='A homework reminder is ready. Open StuddyBuddy to see what’s next.';
const GENERIC_EXTRA_HELP_BODY='Open StuddyBuddy for details.';

function safePath(value){
 if(typeof value!=='string'||!value.trim())return '/';
 let parsed;
 try{parsed=new URL(value.trim(),self.location.origin);}catch{return '/';}
 if(parsed.protocol!=='https:'&&parsed.protocol!=='http:')return '/';
 if(parsed.origin!==self.location.origin)return '/';
 return `${parsed.pathname||'/'}${parsed.search}${parsed.hash}`;
}

function titleFor(data){
 return data&&data.kind==='extra-help'?EXTRA_HELP_TITLE:NOTIFICATION_TITLE;
}

function bodyFor(data){
 if(data&&data.kind==='homework')return GENERIC_HOMEWORK_BODY;
 if(data&&data.kind==='extra-help')return GENERIC_EXTRA_HELP_BODY;
 return GENERIC_STUDY_BODY;
}

function tagFor(data){
 if(!data||data.kind!=='extra-help')return 'studdybuddy-reminder';
 const tag=data.tag;
 return typeof tag==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(tag)?tag:'studdybuddy-reminder';
}

self.addEventListener('push',event=>{
 let data={};
 try{
  const parsed=event.data?event.data.json():{};
  if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))data=parsed;
 }catch{data={};}
 const options={
  body:bodyFor(data),
  tag:tagFor(data),
  renotify:false,
  requireInteraction:false,
  icon:'/icons/icon-192.png',
  badge:'/icons/badge-72.png',
  data:{url:safePath(data.url)}
 };
 event.waitUntil(self.registration.showNotification(titleFor(data),options));
});

self.addEventListener('notificationclick',event=>{
 const notification=event.notification;
 if(notification&&typeof notification.close==='function')notification.close();
 const target=safePath(notification&&notification.data?notification.data.url:undefined);
 event.waitUntil((async()=>{
  const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  for(const client of windows){
   let current;
   try{current=new URL(client.url);}catch{continue;}
   if(current.origin!==self.location.origin)continue;
   try{await client.focus();}catch{/* Focus can fail when the app is closed. */}
   const destination=new URL(target,self.location.origin).href;
   if(typeof client.navigate==='function'&&current.href!==destination){
    try{await client.navigate(destination);}catch{/* Keeping the focused app is safer than failing the click. */}
   }
   return;
  }
  await self.clients.openWindow(new URL(target,self.location.origin).href);
 })());
});
