import {createCommunityApp} from './app.mjs';
import {configFromEnv} from './config.mjs';
process.umask(0o077);
const config=configFromEnv(process.env);
const app=createCommunityApp(config);
app.server.listen(config.port,config.host,()=>console.log(`StuddyBuddy community listening on ${config.host}:${config.port}`));
app.server.on('error',error=>{console.error('Community server could not start:',error.message);process.exitCode=1;app.store.close();});
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{app.close().then(()=>process.exit(0)).catch(()=>process.exit(1));});
