export interface Viewer {id:string;username:string;displayName:string;role:'student'|'teacher'|'parent'|'admin';campus:'rdhs'|'rdms';verified:boolean;leaderboardOptIn:boolean}
let csrfToken:string|null=null;
export function setCsrfToken(token:string|null){csrfToken=token;}
export async function api<T>(path:string,body?:unknown,method?:string):Promise<T>{
 if(!path.startsWith('/')||path.startsWith('//')||path.includes('\\'))throw new Error('Only this community server can receive requests.');
 const headers:Record<string,string>={Accept:'application/json'};
 const verb=method??(body===undefined?'GET':'POST');
 if(body!==undefined)headers['Content-Type']='application/json';
 if(csrfToken&&!['GET','HEAD'].includes(verb))headers['x-csrf-token']=csrfToken;
 let response:Response;
 try{response=await fetch(path.startsWith('/api/')?path:`/api${path}`,{method:verb,credentials:'same-origin',headers,body:body===undefined?undefined:JSON.stringify(body)});}catch{throw new Error('The community server could not be reached. Your private study tools are still available.');}
 let result:Record<string,unknown>;
 try{result=await response.json();}catch{throw new Error('The community server is not available at this address. Open your private study tools instead.');}
 if(!response.ok){if(response.status===401){csrfToken=null;window.dispatchEvent(new Event('community:sessionexpired'));}throw new Error(typeof result.error==='string'?result.error:'That action could not be completed. Please try again.');}
 return result as T;
}
