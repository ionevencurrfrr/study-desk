import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {api} from './api';
import {NotificationSettings} from './NotificationSettings';
import {EASTERN_TIME_ZONE,type PushPreferences} from './push-client';

vi.mock('./api',()=>({api:vi.fn()}));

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

function defaults(overrides:Partial<PushPreferences>={}):PushPreferences{
 return {enabled:false,homework:true,study:true,overdue:false,extraHelp:false,time:'16:00',timezone:EASTERN_TIME_ZONE,...overrides};
}

const subscription={
 endpoint:'https://push.example.test/subscription/this-phone',
 toJSON:()=>({endpoint:'https://push.example.test/subscription/this-phone',expirationTime:null,keys:{p256dh:'browser-key',auth:'browser-auth'}}),
 unsubscribe:vi.fn(async()=>true)
};

type BrowserOptions={
 permission?:NotificationPermission;
 configured?:boolean;
 publicKey?:string;
 notice?:string;
 preferences?:PushPreferences;
 existingSubscription?:boolean;
 reconnectFails?:boolean;
 ios?:boolean;
 standalone?:boolean;
 missingPushManager?:boolean;
};

function installBrowser(options:BrowserOptions={}){
 const notification={permission:(options.permission??'default') as NotificationPermission,requestPermission:vi.fn()};
 notification.requestPermission.mockImplementation(async()=>{
  notification.permission='granted';
  return 'granted' as NotificationPermission;
 });
 const manager={
  getSubscription:vi.fn(async()=>options.existingSubscription?subscription as unknown as PushSubscription:null),
  subscribe:vi.fn(async()=>subscription as unknown as PushSubscription)
 };
 const registration={pushManager:manager};
 const serviceWorker={
  register:vi.fn(async()=>registration as unknown as ServiceWorkerRegistration),
  getRegistration:vi.fn(async()=>registration as unknown as ServiceWorkerRegistration)
 };
 define(window,'isSecureContext',true);
 define(window,'Notification',notification);
 if(!options.missingPushManager)define(window,'PushManager',function PushManager(){});
 define(window.navigator,'serviceWorker',serviceWorker);
 define(window.navigator,'userAgent',options.ios?'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1':'Mozilla/5.0 (X11; Linux x86_64) Chrome/128.0 Safari/537.36');
 define(window.navigator,'standalone',options.standalone??false);
 define(window,'matchMedia',((query:string)=>({
  matches:options.standalone===true&&query.includes('standalone'),media:query,onchange:null,
  addListener(){},removeListener(){},addEventListener(){},removeEventListener(){},dispatchEvent(){return false;}
 })) as typeof window.matchMedia);
 const prefs=options.preferences??defaults();
 vi.mocked(api).mockImplementation((async (path:string,body?:unknown,method?:string)=>{
  if(path==='/push/attention')return {item:{notice:'Demo in-app records only.',overdue:{count:0,items:[]},dueTomorrow:{count:0,items:[]}}};
  if(path==='/push/config')return {configured:options.configured??true,publicKey:options.publicKey??'AQID',notice:options.notice};
  if(path==='/push/preferences'&&(!method||method==='GET'))return {item:prefs};
  if(path==='/push/preferences'&&method==='PATCH')return {item:{...prefs,...(body as Partial<PushPreferences>)}};
  if(path==='/push/subscriptions'){
   if(options.reconnectFails)throw new Error('This sign-in is no longer active.');
   return {ok:true};
  }
  throw new Error(`Unexpected API request ${method??'GET'} ${path}`);
 }) as unknown as typeof api);
 return {notification,manager,registration,serviceWorker,requestPermission:notification.requestPermission,prefs};
}

beforeEach(()=>{vi.mocked(api).mockReset();});
afterEach(()=>{cleanup();restoreWindow();vi.clearAllMocks();});

it('shows an unsupported browser state without requesting permission',async()=>{
 installBrowser({missingPushManager:true});
 render(<NotificationSettings/>);
 expect(await screen.findByText(/can’t subscribe to notifications/i)).toBeInTheDocument();
 expect(screen.getByRole('button',{name:'Turn on notifications'})).toBeDisabled();
 expect(installBrowserQuery('requestPermission')).not.toHaveBeenCalled();
});

it('does not pretend reminders are enabled when the server has no Web Push keys',async()=>{
 installBrowser({configured:false,publicKey:'',notice:'No Web Push keys are set on this server.',preferences:defaults({enabled:true})});
 render(<NotificationSettings/>);
 expect(await screen.findByText(/not set up on this server/i)).toBeInTheDocument();
 expect(screen.getByText('No Web Push keys are set on this server.')).toBeInTheDocument();
 expect(screen.queryByText('On for this browser')).not.toBeInTheDocument();
 expect(screen.getByRole('button',{name:'Turn on notifications'})).toBeDisabled();
 expect(installBrowserQuery('requestPermission')).not.toHaveBeenCalled();
});

it('shows blocked guidance and never re-prompts automatically',async()=>{
 installBrowser({permission:'denied'});
 render(<NotificationSettings/>);
 expect(await screen.findByText(/notifications are blocked/i)).toBeInTheDocument();
 expect(screen.getByText(/Settings → Notifications → StuddyBuddy → Allow Notifications/)).toBeInTheDocument();
 expect(screen.getByRole('button',{name:'Turn on notifications'})).toBeDisabled();
 expect(installBrowserQuery('requestPermission')).not.toHaveBeenCalled();
});

it('gives exact iPhone Add to Home Screen and Allow steps, and only enables permission in the installed app',async()=>{
 installBrowser({ios:true,standalone:false});
 const first=render(<NotificationSettings/>);
 expect((await screen.findAllByText(/Add to Home Screen/i)).length).toBeGreaterThan(0);
 expect(screen.getByText(/Home Screen icon, not from a Safari tab/i)).toBeInTheDocument();
 expect(screen.getByText('Allow')).toBeInTheDocument();
 expect(screen.getByRole('button',{name:'Turn on notifications'})).toBeDisabled();
 first.unmount();

 installBrowser({ios:true,standalone:true});
 render(<NotificationSettings/>);
 const button=await screen.findByRole('button',{name:'Turn on notifications'});
 expect(button).toBeEnabled();
 expect(screen.getByText(/using the installed Home Screen app/i)).toBeInTheDocument();
 expect(installBrowserQuery('requestPermission')).not.toHaveBeenCalled();
});

it('requests permission from the explicit button, registers the worker, subscribes with VAPID and saves preferences',async()=>{
 const browser=installBrowser();
 render(<NotificationSettings/>);
 const button=await screen.findByRole('button',{name:'Turn on notifications'});
 expect(button).toBeEnabled();
 expect(installBrowserQuery('requestPermission')).not.toHaveBeenCalled();
 fireEvent.click(button);
 expect(await screen.findByText('On for this browser')).toBeInTheDocument();
 expect(browser.requestPermission).toHaveBeenCalledTimes(1);
 expect(browser.serviceWorker.register).toHaveBeenCalledWith('/sw.js',{scope:'/'});
 expect(browser.manager.subscribe).toHaveBeenCalledWith({userVisibleOnly:true,applicationServerKey:new Uint8Array([1,2,3])});
 expect(api).toHaveBeenCalledWith('/push/subscriptions',subscription.toJSON());
 expect(api).toHaveBeenCalledWith('/push/preferences',{enabled:true,homework:true,study:true,overdue:false,extraHelp:false,time:'16:00',timezone:EASTERN_TIME_ZONE},'PATCH');
 expect(screen.getByText(/signing out stops server delivery for this sign-in/i)).toBeInTheDocument();
 expect(screen.getByText(/cannot prove delivery/i)).toBeInTheDocument();
});

it('turns off the server and browser subscription then clears the saved preference',async()=>{
 const browser=installBrowser({permission:'granted',existingSubscription:true,preferences:defaults({enabled:true})});
 render(<NotificationSettings/>);
 expect(await screen.findByText('On for this browser')).toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'Turn off notifications'}));
 expect(await screen.findByText(/notifications are off/i)).toBeInTheDocument();
 expect(api).toHaveBeenCalledWith('/push/subscriptions',{endpoint:subscription.endpoint},'DELETE');
 expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
 expect(api).toHaveBeenCalledWith('/push/preferences',{enabled:false},'PATCH');
 expect(browser.manager.subscribe).not.toHaveBeenCalled();
});

it('does not claim this browser is on when an existing subscription cannot be reconnected to this sign-in',async()=>{
 installBrowser({permission:'granted',existingSubscription:true,preferences:defaults({enabled:true}),reconnectFails:true});
 render(<NotificationSettings/>);
 expect(await screen.findByRole('alert')).toHaveTextContent(/could not be reconnected/i);
 expect(screen.queryByText('On for this browser')).not.toBeInTheDocument();
 expect(screen.getByRole('button',{name:'Turn on notifications'})).toBeEnabled();
});

it('requires at least one reminder type before claiming notifications are on',async()=>{
 installBrowser({permission:'granted',existingSubscription:true,preferences:defaults({enabled:true,homework:false,study:false})});
 render(<NotificationSettings/>);
 expect(await screen.findByText(/choose at least one reminder type/i)).toBeInTheDocument();
 expect(screen.queryByText('On for this browser')).not.toBeInTheDocument();
 expect(screen.getByRole('button',{name:'Turn on notifications'})).toBeDisabled();
});

it('waits for saved reminder types before claiming this browser is on',async()=>{
 installBrowser({permission:'granted',existingSubscription:true,preferences:defaults({enabled:true,homework:false,study:false})});
 render(<NotificationSettings/>);
 expect(await screen.findByText(/choose at least one reminder type/i)).toBeInTheDocument();
 fireEvent.click(screen.getByLabelText(/Homework due tomorrow/i));
 expect(screen.queryByText('On for this browser')).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'Save reminder choices'}));
 expect(await screen.findByText('On for this browser')).toBeInTheDocument();
});

it('labels overdue-work reminders for each viewer role without shaming language',async()=>{
 installBrowser({permission:'granted',existingSubscription:true,preferences:defaults({enabled:true})});
 const view=render(<NotificationSettings role="student"/>);
 expect(await screen.findByLabelText('Work that needs checking')).not.toBeChecked();
 view.rerender(<NotificationSettings role="parent"/>);
 expect(screen.getByLabelText('Linked child homework that needs checking')).toBeInTheDocument();
 view.rerender(<NotificationSettings role="teacher"/>);
 expect(screen.getByLabelText('Class submissions that need follow-up')).toBeInTheDocument();
 expect(screen.queryByText(/falling behind/i)).not.toBeInTheDocument();
});

it('keeps overdue reminders off by default and submits the changed preference in one combined digest choice',async()=>{
 installBrowser({permission:'granted',existingSubscription:true,preferences:defaults({enabled:true,overdue:false})});
 render(<NotificationSettings role="student"/>);
 const overdue=await screen.findByLabelText('Work that needs checking');
 expect(overdue).not.toBeChecked();
 fireEvent.click(overdue);
 fireEvent.click(screen.getByRole('button',{name:'Save reminder choices'}));
 expect(await screen.findByText(/reminder choices saved/i)).toBeInTheDocument();
 await waitFor(()=>expect(api).toHaveBeenCalledWith('/push/preferences',{enabled:true,homework:true,study:true,overdue:true,extraHelp:false,time:'16:00',timezone:EASTERN_TIME_ZONE},'PATCH'));
});

it('offers a clear extra-help opt-in only to student and teacher roles',async()=>{
 installBrowser({permission:'granted',existingSubscription:true,preferences:defaults({enabled:true,extraHelp:false})});
 const view=render(<NotificationSettings role="student"/>);
 const studentBox=await screen.findByLabelText('Extra help updates');
 expect(studentBox).not.toBeChecked();
 expect(screen.getByText(/separately from the daily digest time/i)).toBeInTheDocument();
 view.rerender(<NotificationSettings role="parent"/>);
 expect(screen.queryByLabelText('Extra help updates')).not.toBeInTheDocument();
 view.rerender(<NotificationSettings role="teacher"/>);
 expect(screen.getByLabelText('Extra help updates')).toBeInTheDocument();
});

it('treats extra-help opt-in as a reminder type for on-state and saving',async()=>{
 installBrowser({permission:'granted',existingSubscription:true,preferences:defaults({enabled:true,homework:false,study:false,overdue:false,extraHelp:false})});
 render(<NotificationSettings role="student"/>);
 expect(await screen.findByText(/choose at least one reminder type/i)).toBeInTheDocument();
 expect(screen.queryByText('On for this browser')).not.toBeInTheDocument();

 fireEvent.click(screen.getByLabelText('Extra help updates'));
 expect(screen.queryByText('On for this browser')).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'Save reminder choices'}));
 expect(await screen.findByText('On for this browser')).toBeInTheDocument();
 await waitFor(()=>expect(api).toHaveBeenCalledWith('/push/preferences',{enabled:true,homework:false,study:false,overdue:false,extraHelp:true,time:'16:00',timezone:EASTERN_TIME_ZONE},'PATCH'));
});

it('includes an already-saved extra-help opt-in when turning on this browser',async()=>{
 installBrowser({permission:'default',preferences:defaults({enabled:false,homework:false,study:false,overdue:false,extraHelp:true})});
 render(<NotificationSettings role="student"/>);
 const button=await screen.findByRole('button',{name:'Turn on notifications'});
 expect(button).toBeEnabled();
 fireEvent.click(button);
 expect(await screen.findByText('On for this browser')).toBeInTheDocument();
 expect(api).toHaveBeenCalledWith('/push/preferences',{enabled:true,homework:false,study:false,overdue:false,extraHelp:true,time:'16:00',timezone:EASTERN_TIME_ZONE},'PATCH');
});

it('validates the 07:00–21:00 Eastern window before saving reminder choices',async()=>{
 installBrowser({permission:'granted',existingSubscription:true,preferences:defaults({enabled:true})});
 render(<NotificationSettings/>);
 const time=await screen.findByLabelText('Reminder time (Eastern)');
 fireEvent.change(time,{target:{value:'06:30'}});
 fireEvent.click(screen.getByRole('button',{name:'Save reminder choices'}));
 expect(await screen.findByRole('alert')).toHaveTextContent(/7:00 AM and 9:00 PM/);
 expect(api).not.toHaveBeenCalledWith('/push/preferences',expect.anything(),'PATCH');

 fireEvent.change(time,{target:{value:'20:30'}});
 fireEvent.click(screen.getByLabelText(/Study reminder/i));
 fireEvent.click(screen.getByRole('button',{name:'Save reminder choices'}));
 expect(await screen.findByText(/reminder choices saved/i)).toBeInTheDocument();
 await waitFor(()=>expect(api).toHaveBeenCalledWith('/push/preferences',{enabled:true,homework:true,study:false,overdue:false,extraHelp:false,time:'20:30',timezone:EASTERN_TIME_ZONE},'PATCH'));
});

function installBrowserQuery(key:'requestPermission'){
 const notification=window.Notification as unknown as {requestPermission:ReturnType<typeof vi.fn>};
 return notification[key];
}
