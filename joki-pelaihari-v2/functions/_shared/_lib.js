import {createHmac,createHash} from 'node:crypto';
const isIP = input => {
  const value = String(input || '').trim();
  if (!value) return 0;
  const octets = value.split('.');
  if (octets.length === 4 && octets.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)) return 4;
  if (!value.includes(':') || !/^[0-9a-f:.]+$/i.test(value)) return 0;
  try { return new URL('http://[' + value + ']/').hostname.startsWith('[') ? 6 : 0; }
  catch { return 0; }
};

const hasServiceCredential=()=>{
 const key=process.env.SUPABASE_SERVICE_ROLE_KEY||'';
 return (key.startsWith('sb_secret_') && key.length>=35)
     || (key.startsWith('eyJ') && key.split('.').length===3 && key.length>100);
};
export const configured=()=>Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_PUBLISHABLE_KEY && process.env.JP_ADMIN_EMAILS && hasServiceCredential());
const cfg=()=>({
 url:(process.env.SUPABASE_URL||'').replace(/\/+$/,''),
 pub:process.env.SUPABASE_PUBLISHABLE_KEY||'',
 secret:process.env.SUPABASE_SERVICE_ROLE_KEY||''
});
export const send=(res,status,obj)=>{
 res.setHeader('Cache-Control','no-store, max-age=0');
 res.setHeader('X-Content-Type-Options','nosniff');
 return res.status(status).json(obj);
};
export const str=(s,max=300)=>typeof s==='string'?s.trim().slice(0,max):'';
export const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(x);
export const sameOrigin=req=>{
 const origin=req.headers.origin;
 if(typeof origin!=='string'||origin.length>300)return false;
 // Browser submissions must originate from this exact HTTPS origin
 if(req.headers['sec-fetch-site'] && req.headers['sec-fetch-site']!=='same-origin')return false;
 try{
  const u=new URL(origin);
  const host=String(req.headers.host||'').toLowerCase();
  return u.protocol==='https:' && u.username==='' && u.password==='' &&
         u.host.toLowerCase()===host && u.pathname==='/' && !u.search && !u.hash;
 }catch{return false;}
};
export const payload=(req,max=16000)=>{
 if(!/^application\/json(?:\s*;|\s*$)/i.test(String(req.headers['content-type']||'')))throw Object.assign(new Error('JSON diperlukan'),{status:415});
 const size=Number(req.headers['content-length']||0);
 if(size>max)throw Object.assign(new Error('Data terlalu besar'),{status:413});
 const body=req.body;
 if(!body||typeof body!=='object'||Array.isArray(body)||JSON.stringify(body).length>max)throw Object.assign(new Error('Format data tidak valid'),{status:400});
 return body;
};
export const readCookies=req=>Object.fromEntries((req.headers.cookie||'').split(';').map(x=>x.trim()).filter(Boolean).map(x=>{const i=x.indexOf('=');return [x.slice(0,i),x.slice(i+1)];}));
const cookie=(key,val,age)=>key+'='+encodeURIComponent(val)+'; Path=/; HttpOnly; Secure; SameSite=Lax; '+(age?'Max-Age='+age:'Max-Age=0');
export const writeSession=(res,tokens)=>{
 if(!tokens || typeof tokens.access_token!=='string' || !tokens.access_token.startsWith('eyJ'))
  throw Object.assign(new Error('Token login tidak valid'),{status:401});
 // MFA verification responses and token refreshes may differ in shape
 // Never write the literal word "undefined" as a refresh cookie
 const cookies=[cookie('__Host-jp-access',tokens.access_token,
   Math.min(Math.max(Number(tokens.expires_in)||3600,300),7200))];
 if(typeof tokens.refresh_token==='string' && tokens.refresh_token.length>12)
  cookies.push(cookie('__Host-jp-refresh',tokens.refresh_token,7*24*3600));
 res.setHeader('Set-Cookie',cookies);
};
export const clearSession=res=>res.setHeader('Set-Cookie',[cookie('__Host-jp-access','',0),cookie('__Host-jp-refresh','',0)]);
export async function supa(path,{method='GET',body,token,service=false,query}={}){
 const c=cfg();
 if(!configured())throw Object.assign(new Error('Database belum dikonfigurasi'),{status:503});
 const p=path.startsWith('/')?path:'/'+path;
 const url=c.url+p+(query?'?'+new URLSearchParams(query).toString():'');
 const apiKey=service?c.secret:c.pub;
 const headers={apikey:apiKey};
 // Modern Supabase sb_secret_ / sb_publishable_ keys are not JWTs:
 // send them in apikey only. Authorization is reserved for signed-in user JWTs
 // or legacy service_role/anon JWT keys.
 if(token)headers.Authorization='Bearer '+token;
 else if(apiKey.startsWith('eyJ'))headers.Authorization='Bearer '+apiKey;
 if(body!==undefined)headers['Content-Type']='application/json';
 if(service)headers.Prefer='return=representation';
 let r;
 try{r=await fetch(url,{method,headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10000)});}
 catch(e){throw Object.assign(new Error('Koneksi database gagal'),{status:503});}
 let out;
 try{out=await r.json();}catch{out=null;}
 if(!r.ok){const err=new Error(r.status===401||r.status===403?'Akses tidak diizinkan':'Permintaan database gagal');err.status=r.status;err.internal=String(out?.message||out?.msg||out?.error_description||'').slice(0,200);throw err;}
 return out;
}
export const db=(table,opt={})=>supa('/rest/v1/'+table,{...opt,service:true});
export const allowlisted=email=>(process.env.JP_ADMIN_EMAILS||'').toLowerCase().split(',').map(x=>x.trim()).filter(Boolean).includes(String(email||'').toLowerCase());
export async function adminRole(user){
 if(!user?.id||!user?.email||!user.email_confirmed_at)return null;
 if(allowlisted(user.email))return 'owner';
 const rows=await db('jp_admin_users',{query:{select:'role,active',user_id:'eq.'+user.id,limit:'1'}});
 return rows?.[0]?.active?rows[0].role:null;
}
export const validOrderStatus=new Set(['baru','diproses','revisi','selesai','dibatalkan']);
export const validPaymentStatus=new Set(['belum_bayar','dp','lunas']);
export const validReviewStatus=new Set(['pending','approved','rejected']);
export async function passwordLeaked(password){
 const hash=createHash('sha1').update(password).digest('hex').toUpperCase();
 let response;
 try{response=await fetch('https://api.pwnedpasswords.com/range/'+hash.slice(0,5),
  {headers:{'Add-Padding':'true'},signal:AbortSignal.timeout(5000)});}
 catch{throw Object.assign(new Error('Pemeriksaan keamanan sandi gagal sementara'),{status:503});}
 if(!response.ok)throw Object.assign(new Error('Pemeriksaan keamanan sandi gagal sementara'),{status:503});
 const data=await response.text();
 return data.split(/\r?\n/).some(x=>x.slice(0,35)===hash.slice(5)&&x[35]===':'&&Number(x.slice(36))>0);
}
export function getAal(token){
 try{return JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString('utf8')).aal||'aal1'}catch{return 'aal1'}
}
export async function preMfaAdmin(req,res){
 const cookies=readCookies(req);
 let access='',refresh='';
 try{
  access=decodeURIComponent(cookies['__Host-jp-access']||'');
  refresh=decodeURIComponent(cookies['__Host-jp-refresh']||'');
 }catch{
  return null;
 }
 if(!access && !refresh)return null;
 let user=null;
 if(access){
  try{
   user=await supa('/auth/v1/user',{token:access});
  }catch(e){
   // 5xx / timeout is transient: do not delete a valid session or
   // interpret a network outage as a password logout
   if(e.status!==401 && e.status!==403)throw e;
  }
 }
 if(!user && refresh){
  let tokens;
  try{
   tokens=await supa('/auth/v1/token?grant_type=refresh_token',{
    method:'POST',body:{refresh_token:refresh}
   });
  }catch(e){
   // Another concurrent request may already have rotated the refresh token
   // Never clear the newer cookies from the response of a stale request
   if(e.status===401 || e.status===403)return null;
   throw e;
  }
  if(!tokens?.access_token)return null;
  access=tokens.access_token;
  // Validate refreshed session BEFORE writing replacement cookies
  user=await supa('/auth/v1/user',{token:access});
  writeSession(res,tokens);
 }
 if(!user)return null;
 const role=await adminRole(user);
 if(!role)return null;
 return {id:user.id,email:user.email,role,token:access,aal:getAal(access),
  factors:Array.isArray(user.factors)?user.factors:[]};
}
export async function authorize(req,res){
 const user=await preMfaAdmin(req,res);
 if(!user||user.aal!=='aal2')return null;
 return {id:user.id,email:user.email,role};
}
async function consumeRateLimit(scope,max,seconds){
 const hash=createHmac('sha256',process.env.SUPABASE_SERVICE_ROLE_KEY)
  .update(scope).digest('hex');
 const data=await supa('/rest/v1/rpc/jp_consume_rate_limit',{
  method:'POST',body:{p_key:hash,p_max:max,p_seconds:seconds},service:true
 });
 return data===true;
}
export async function rateLimit(req,action,max,seconds){
 // Prefer the last IP inserted by the trusted proxy, not a spoofable
 // leftmost X-Forwarded-For entry supplied by an upstream client
 const forwarded=String(req.headers['x-forwarded-for']||'')
  .split(',').map(ip=>ip.trim()).filter(ip=>isIP(ip));
 const real=String(req.headers['x-real-ip']||'').trim();
 const ip=forwarded.at(-1)||(isIP(real)?real:'unknown');
 return consumeRateLimit('ip:'+action+':'+ip,max,seconds);
}
export async function rateLimitIdentity(identity,action,max,seconds){
 const value=String(identity||'').trim().toLowerCase().slice(0,254);
 return consumeRateLimit('account:'+action+':'+value,max,seconds);
}
export async function audit(actor,action,entity,entityId){
 try{await db('jp_audit_logs',{method:'POST',body:{actor_id:actor,action,entity,entity_id:entityId||null}});}catch{}
}
export function fail(res,e){
 const status=[400,401,403,404,405,409,413,415,429,503].includes(e?.status)?e.status:500;
 return send(res,status,{error:status===500?'Terjadi kesalahan server':e?.message||'Permintaan gagal'});
}
