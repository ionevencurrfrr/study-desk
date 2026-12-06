import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {api} from './api';
import {
  decodeApplicationServerKey,
  EASTERN_TIME_ZONE,
  getPushConfig,
  getPushPreferences,
  isIOS,
  isStandalone,
  pushSupport,
  refreshSubscriptionRegistration,
  savePushPreferences,
  subscribeCurrentBrowser,
  unsubscribeCurrentBrowser,
  validPushTime
} from './push-client';

vi.mock('./api',()=>({api:vi.fn()}));

type PushSubscriptionLike={
  endpoint:string;
  toJSON:()=>Record<string,unknown>;
  unsubscribe:()=>Promise<boolean>;
};

const savedDescriptors:{target:object;key:string;descriptor:PropertyDescriptor|undefined}[]=[];

function define(target:object,key:string,value:unknown){
  if(!savedDescriptors.some(saved=>saved.target===target&&saved.key===key)){
    savedDescriptors.push({target,key,descriptor:Object.getOwnPropertyDescriptor(target,key)});
  }
  Object.defineProperty(target,key,{configurable:true,writable:true,value});
}

function restoreWindow(){
  for(const {target,key,descriptor} of savedDescriptors.reverse()){
    if(descriptor)Object.defineProperty(target,key,descriptor);
    else delete (target as Record<string,unknown>)[key];
  }
  savedDescriptors.length=0;
}

function installBrowser(options:{permission?:NotificationPermission;secure?:boolean;ios?:boolean;standalone?:boolean}={}){
  const order:string[]=[];
  const subscription:PushSubscriptionLike={
    endpoint:'https://push.example.test/subscription/one',
    toJSON:()=>({endpoint:'https://push.example.test/subscription/one',expirationTime:null,keys:{p256dh:'student-key',auth:'student-auth'}}),
    unsubscribe:vi.fn(async()=>{order.push('unsubscribe');return true;})
  };
  const manager={
    getSubscription:vi.fn(async():Promise<PushSubscription|null>=>null),
    subscribe:vi.fn(async()=>{order.push('subscribe');return subscription as unknown as PushSubscription;})
  };
  const registration={pushManager:manager};
  const serviceWorker={
    register:vi.fn(async()=>{order.push('register');return registration;}),
    getRegistration:vi.fn(async()=>registration as unknown as ServiceWorkerRegistration)
  };
  const notification={
    permission:(options.permission??'default') as NotificationPermission,
    requestPermission:vi.fn(async()=>{order.push('permission');return 'granted' as NotificationPermission;})
  };
  define(window,'isSecureContext',options.secure??true);
  define(window,'PushManager',function PushManager(){});
  define(window,'Notification',notification);
  define(window.navigator,'serviceWorker',serviceWorker);
  define(window.navigator,'userAgent',options.ios?'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1':'Mozilla/5.0 (X11; Linux x86_64) Chrome/128.0 Safari/537.36');
  define(window.navigator,'standalone',options.standalone??false);
  define(window,'matchMedia',((query:string)=>({matches:options.standalone===true&&query.includes('standalone'),media:query,onchange:null,addListener(){},removeListener(){},addEventListener(){},removeEventListener(){},dispatchEvent(){return false;}})) as typeof window.matchMedia);
  return {order,subscription,manager,registration,serviceWorker,notification};
}

beforeEach(()=>{
  vi.mocked(api).mockReset();
});

afterEach(()=>{
  restoreWindow();
  vi.unstubAllGlobals();
});

it('reports no support clearly for insecure pages and incomplete browsers',()=>{
  const browser=installBrowser({secure:false});
  expect(pushSupport()).toEqual({supported:false,reason:'insecure'});
  define(window,'isSecureContext',true);
  delete (window as unknown as Record<string,unknown>).PushManager;
  expect(pushSupport()).toEqual({supported:false,reason:'browser'});
  expect(browser.notification.requestPermission).not.toHaveBeenCalled();
});

it('reports support and iPhone installation state without prompting',()=>{
  installBrowser({ios:true,standalone:false});
  expect(pushSupport()).toEqual({supported:true});
  expect(isIOS()).toBe(true);
  expect(isStandalone()).toBe(false);
  expect((window.Notification as unknown as {requestPermission:ReturnType<typeof vi.fn>}).requestPermission).not.toHaveBeenCalled();
});

it('decodes a URL-safe VAPID key and accepts only the 07:00–21:00 Eastern window',()=>{
  expect(Array.from(decodeApplicationServerKey('AQID'))).toEqual([1,2,3]);
  expect(()=>decodeApplicationServerKey('')).toThrow(/public key/i);
  expect(validPushTime('07:00')).toBe(true);
  expect(validPushTime('21:00')).toBe(true);
  expect(validPushTime('06:59')).toBe(false);
  expect(validPushTime('21:01')).toBe(false);
  expect(validPushTime('7:00')).toBe(false);
});

it('requests permission first, registers the root worker, subscribes with VAPID and persists the browser subscription',async()=>{
  const browser=installBrowser();
  vi.mocked(api).mockResolvedValue({ok:true});
  const subscription=await subscribeCurrentBrowser('AQID');
  expect(subscription).toBe(browser.subscription);
  expect(browser.order).toEqual(['permission','register','subscribe']);
  expect(browser.serviceWorker.register).toHaveBeenCalledWith('/sw.js',{scope:'/'});
  expect(browser.manager.subscribe).toHaveBeenCalledWith({userVisibleOnly:true,applicationServerKey:new Uint8Array([1,2,3])});
  expect(api).toHaveBeenCalledWith('/push/subscriptions',browser.subscription.toJSON());
});

it('stops before registering anything when permission is denied',async()=>{
  const browser=installBrowser();
  browser.notification.requestPermission.mockResolvedValue('denied');
  await expect(subscribeCurrentBrowser('AQID')).rejects.toThrow(/blocked/i);
  expect(browser.serviceWorker.register).not.toHaveBeenCalled();
  expect(api).not.toHaveBeenCalled();
});

it('reconnects an existing browser subscription to the current sign-in without prompting or subscribing again',async()=>{
  const browser=installBrowser({permission:'granted'});
  browser.manager.getSubscription.mockResolvedValue(browser.subscription as unknown as PushSubscription);
  vi.mocked(api).mockResolvedValue({ok:true});
  await expect(refreshSubscriptionRegistration()).resolves.toBe(browser.subscription);
  expect(browser.notification.requestPermission).not.toHaveBeenCalled();
  expect(browser.serviceWorker.register).not.toHaveBeenCalled();
  expect(browser.manager.subscribe).not.toHaveBeenCalled();
  expect(api).toHaveBeenCalledWith('/push/subscriptions',browser.subscription.toJSON());
});

it('refuses to subscribe when the server has no public key',async()=>{
  const browser=installBrowser();
  await expect(subscribeCurrentBrowser('')).rejects.toThrow(/not configured/i);
  expect(browser.notification.requestPermission).not.toHaveBeenCalled();
});

it('opts out of the server subscription, the browser subscription and the saved preference',async()=>{
  const browser=installBrowser({permission:'granted'});
  browser.manager.getSubscription.mockResolvedValue(browser.subscription as unknown as PushSubscription);
  vi.mocked(api).mockResolvedValue({ok:true});
  await unsubscribeCurrentBrowser();
  expect(api).toHaveBeenNthCalledWith(1,'/push/subscriptions',{endpoint:browser.subscription.endpoint},'DELETE');
  expect(browser.subscription.unsubscribe).toHaveBeenCalledTimes(1);
  expect(api).toHaveBeenNthCalledWith(2,'/push/preferences',{enabled:false},'PATCH');
  expect(browser.order).toEqual(['unsubscribe']);
});

it('loads the documented config and preference shapes through the CSRF API client',async()=>{
  vi.mocked(api).mockImplementation(async (path)=>{
    if(path==='/push/config')return {configured:true,publicKey:'AQID',notice:'Reminders are optional.'};
    return {item:{enabled:false,homework:true,study:true,time:'16:00',timezone:EASTERN_TIME_ZONE}};
  });
  await expect(getPushConfig()).resolves.toEqual({configured:true,publicKey:'AQID',notice:'Reminders are optional.'});
  await expect(getPushPreferences()).resolves.toEqual({item:{enabled:false,homework:true,study:true,overdue:false,extraHelp:false,time:'16:00',timezone:EASTERN_TIME_ZONE}});
  expect(api).toHaveBeenNthCalledWith(1,'/push/config');
  expect(api).toHaveBeenNthCalledWith(2,'/push/preferences');
});

it('rejects an out-of-hours reminder without sending it and saves valid Eastern preferences',async()=>{
  vi.mocked(api).mockResolvedValue({item:{enabled:false,homework:true,study:true,overdue:true,extraHelp:true,time:'20:30',timezone:EASTERN_TIME_ZONE}});
  await expect(savePushPreferences({time:'06:30'})).rejects.toThrow(/7:00 AM and 9:00 PM/);
  expect(api).not.toHaveBeenCalled();
  await savePushPreferences({time:'20:30',homework:true,study:false,overdue:true,extraHelp:true,timezone:EASTERN_TIME_ZONE});
  expect(api).toHaveBeenCalledWith('/push/preferences',{time:'20:30',homework:true,study:false,overdue:true,extraHelp:true,timezone:EASTERN_TIME_ZONE},'PATCH');
});

it('normalizes the extra-help opt-in as a real server preference, default off',async()=>{
  vi.mocked(api).mockResolvedValue({item:{enabled:true,homework:false,study:false,overdue:false,extraHelp:true,time:'16:00',timezone:EASTERN_TIME_ZONE}});
  await expect(getPushPreferences()).resolves.toEqual({item:{enabled:true,homework:false,study:false,overdue:false,extraHelp:true,time:'16:00',timezone:EASTERN_TIME_ZONE}});
  vi.mocked(api).mockResolvedValue({item:{enabled:false,homework:false,study:false,time:'16:00'}});
  await expect(getPushPreferences()).resolves.toEqual({item:{enabled:false,homework:false,study:false,overdue:false,extraHelp:false,time:'16:00',timezone:EASTERN_TIME_ZONE}});
});
