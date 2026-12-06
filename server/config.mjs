import {resolve,relative,isAbsolute} from 'node:path';
import {resolveBrand} from './brand.mjs';
export function configFromEnv(env={}){
 const production=env.NODE_ENV==='production';
 const rawPort=env.PORT??'4180';if(!/^\d+$/.test(rawPort)||Number(rawPort)<1||Number(rawPort)>65535)throw new Error('PORT must be an integer from 1 to 65535.');
 if(production&&!env.ALLOWED_HOSTS)throw new Error('Set ALLOWED_HOSTS before starting production.');
 const allowedHosts=(env.ALLOWED_HOSTS||'localhost,127.0.0.1').split(',').map(s=>s.trim().toLowerCase());
 if(allowedHosts.some(s=>!s||s.length>253||!/^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(s)))throw new Error('Each allowed hostname must be explicit, without a protocol, port, path or wildcard.');
 const staticDir=resolve(env.STATIC_DIR||'dist'),dbPath=resolve(env.DB_PATH||'data/community.sqlite');
 const rel=relative(staticDir,dbPath);if(!rel||(!rel.startsWith('..')&&!isAbsolute(rel)))throw new Error('Database files must be outside the public build directory.');
 return {host:env.HOST||'127.0.0.1',port:Number(rawPort),allowedHosts,secureCookies:production||env.COOKIE_SECURE==='true',registrationOpen:env.REGISTRATION_OPEN===undefined?!production:env.REGISTRATION_OPEN==='true',dbPath,staticDir,brand:resolveBrand(env)};
}
