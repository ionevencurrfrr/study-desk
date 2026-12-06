import {api} from './api';

export const EASTERN_TIME_ZONE='America/New_York';
export const PUSH_TIME_MIN='07:00';
export const PUSH_TIME_MAX='21:00';
export const PUSH_TIME_LABEL='7:00 AM–9:00 PM Eastern Time';

export interface PushConfig{configured:boolean;publicKey:string;notice?:string}
export interface PushPreferences{enabled:boolean;homework:boolean;study:boolean;overdue:boolean;extraHelp:boolean;time:string;timezone:string}
export interface PushPreferencesResponse{item:PushPreferences}
export type PushSupport={supported:true}|{supported:false;reason:'insecure'|'browser'};

function currentWindow():Window{return window;}
type NotificationApi={permission:NotificationPermission;requestPermission:()=>Promise<NotificationPermission>};
type PushCapableWindow=Window&{Notification?:NotificationApi;PushManager?:unknown};
function pushWindow():PushCapableWindow{return window as PushCapableWindow;}

export function isIOS(win:Window=currentWindow()):boolean{
 const nav=win.navigator as Navigator&{maxTouchPoints?:number;platform?:string;standalone?:boolean};
 return /iPad|iPhone|iPod/.test(nav.userAgent)||(nav.platform==='MacIntel'&&(nav.maxTouchPoints??0)>1);
}

export function isStandalone(win:Window=currentWindow()):boolean{
 const nav=win.navigator as Navigator&{standalone?:boolean};
 try{return win.matchMedia?.('(display-mode: standalone)').matches===true||nav.standalone===true;}catch{return nav.standalone===true;}
}

export function pushSupport(win:Window=currentWindow()):PushSupport{
 if(win.isSecureContext!==true)return {supported:false,reason:'insecure'};
 const capable=win as PushCapableWindow;
 const nav=win.navigator as Navigator&{serviceWorker?:ServiceWorkerContainer};
 if(typeof capable.Notification==='undefined'||typeof capable.Notification.requestPermission!=='function'||typeof capable.PushManager==='undefined'||!nav.serviceWorker)return {supported:false,reason:'browser'};
 return {supported:true};
}

export function decodeApplicationServerKey(key:string):Uint8Array<ArrayBuffer>{
 const clean=key.trim();
 if(!clean)throw new Error('Notifications are not configured on this server: no public key was provided, so this browser was not subscribed.');
 if(!/^[A-Za-z0-9_-]+={0,2}$/.test(clean))throw new Error('The notification public key is not valid. Nothing was turned on.');
 const base64=clean.replace(/-/g,'+').replace(/_/g,'/');
 const padded=base64+'='.repeat((4-(base64.length%4))%4);
 let binary:string;
 try{binary=atob(padded);}catch{throw new Error('The notification public key is not valid. Nothing was turned on.');}
 if(!binary)throw new Error('The notification public key is not valid. Nothing was turned on.');
 const bytes=new Uint8Array(new ArrayBuffer(binary.length));
 for(let index=0;index<binary.length;index+=1)bytes[index]=binary.charCodeAt(index);
 return bytes;
}

export function validPushTime(value:string):boolean{
 if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value))return false;
 const [hours,minutes]=value.split(':').map(Number);
 const total=hours*60+minutes;
 return total>=7*60&&total<=21*60;
}

export function getPushConfig():Promise<PushConfig>{
 return api<PushConfig>('/push/config').then(config=>({
  configured:config?.configured===true,
  publicKey:typeof config?.publicKey==='string'?config.publicKey:'',
  notice:typeof config?.notice==='string'?config.notice:undefined
 }));
}

function normalizePreferences(item:Partial<PushPreferences>|undefined):PushPreferences{
 return {
  enabled:item?.enabled===true,
  homework:item?.homework===true,
  study:item?.study===true,
  overdue:item?.overdue===true,
  extraHelp:item?.extraHelp===true,
  time:typeof item?.time==='string'?item.time:'19:00',
  timezone:EASTERN_TIME_ZONE
 };
}

export async function getPushPreferences():Promise<PushPreferencesResponse>{
 const result=await api<PushPreferencesResponse>('/push/preferences');
 if(!result?.item)throw new Error('Reminder choices could not be loaded.');
 return {item:normalizePreferences(result.item)};
}

export async function refreshSubscriptionRegistration():Promise<PushSubscription|null>{
 const subscription=await getCurrentSubscription();
 if(!subscription)return null;
 if(typeof subscription.toJSON!=='function')throw new Error('This browser’s saved subscription cannot be read. Turn on notifications again.');
 await api('/push/subscriptions',subscription.toJSON());
 return subscription;
}

export async function getCurrentSubscription():Promise<PushSubscription|null>{
 try{
  const container=(window.navigator as Navigator&{serviceWorker?:ServiceWorkerContainer}).serviceWorker;
  if(!container)return null;
  const registration=await container.getRegistration('/');
  if(!registration?.pushManager)return null;
  return await registration.pushManager.getSubscription();
 }catch{return null;}
}

export async function subscribeCurrentBrowser(publicKey:string):Promise<PushSubscription>{
 const support=pushSupport();
 if(!support.supported)throw new Error(support.reason==='insecure'?'Notifications need an HTTPS page. Open the secure address, then try again.':'This browser cannot subscribe to notifications.');
 const applicationServerKey=decodeApplicationServerKey(publicKey);
 const notification=pushWindow().Notification;
 if(!notification)throw new Error('This browser cannot subscribe to notifications.');
 const permission=await notification.requestPermission();
 if(permission!=='granted')throw new Error(permission==='denied'?'Notifications are blocked for this site. Allow them in your browser or iPhone settings, then try again.':'Notifications were not allowed. Nothing was turned on.');
 const registration=await window.navigator.serviceWorker.register('/sw.js',{scope:'/'});
 let subscription=await registration.pushManager.getSubscription();
 if(!subscription)subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey});
 if(typeof subscription.toJSON!=='function')throw new Error('This browser did not return a subscription that can be saved. Nothing was turned on.');
 await api('/push/subscriptions',subscription.toJSON());
 return subscription;
}

export async function unsubscribeCurrentBrowser():Promise<void>{
 const subscription=await getCurrentSubscription();
 const failures:unknown[]=[];
 if(subscription){
  try{await api('/push/subscriptions',{endpoint:subscription.endpoint},'DELETE');}catch(error){failures.push(error);}
  try{await subscription.unsubscribe();}catch(error){failures.push(error);}
 }
 try{await api('/push/preferences',{enabled:false},'PATCH');}catch(error){failures.push(error);}
 if(failures.length)throw failures[0];
}

export async function savePushPreferences(patch:Partial<PushPreferences>):Promise<PushPreferences>{
 if(patch.time!==undefined&&!validPushTime(patch.time))throw new Error('Choose a reminder time between 7:00 AM and 9:00 PM Eastern Time.');
 const result=await api<PushPreferencesResponse>('/push/preferences',patch,'PATCH');
 if(!result?.item)throw new Error('Reminder choices could not be confirmed. Please try again.');
 return normalizePreferences(result.item);
}
