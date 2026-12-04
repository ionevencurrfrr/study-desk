import {createCommunityApp} from './app.mjs';
import {startPushWorker} from './push.mjs';
import {configFromEnv} from './config.mjs';
process.umask(0o077);
const config=configFromEnv(process.env);

// One VAPID object feeds the HTTP routes, the capability report and the worker.
// Blank values are deliberate: the channel stays installed but honestly reports
// configured:false and delivers nothing until an operator supplies all three.
const pushOptions={
  publicKey:process.env.VAPID_PUBLIC_KEY??'',
  privateKey:process.env.VAPID_PRIVATE_KEY??'',
  subject:process.env.VAPID_SUBJECT??''
};
const app=createCommunityApp({...config,push:pushOptions});

let stopPush=null;
let shutdownPromise=null;

async function shutdown(code){
  if(shutdownPromise)return shutdownPromise;
  shutdownPromise=(async()=>{
    try{
      // Drain an in-flight digest tick before the store is closed, so a send
      // that already claimed its day cannot write into a closed database.
      if(stopPush)await stopPush();
      stopPush=null;
      await app.close();
    }catch(error){
      console.error('Community server shutdown failed:',error.message);
      code=1;
    }
    process.exit(code);
  })();
  return shutdownPromise;
}

// Exactly one worker per process/database, and only in this production entry
// point after the listener is up. createCommunityApp never starts one.
app.server.once('listening',()=>{
  console.log(`StuddyBuddy community listening on ${config.host}:${config.port}`);
  try{
    stopPush=startPushWorker(app.store,pushOptions);
  }catch(error){
    console.error('Push worker could not start:',error.message);
    void shutdown(1);
  }
});
app.server.on('error',error=>{
  console.error('Community server error:',error.message);
  void shutdown(1);
});
for(const signal of ['SIGINT','SIGTERM']){
  process.once(signal,()=>{ void shutdown(0); });
}
app.server.listen(config.port,config.host);
