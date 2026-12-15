// Portable Sites server-only transport. The trusted host supplies its private
// database and fetch. No public routes, secrets, or platform-specific APIs.
import type {Database} from './live-adapter.ts';
import {ConfirmedWriteNotApplied} from './live-adapter.ts';

export const DAILY_LIMIT=100;
export async function migrateTransport(db:Database){
  const result=await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS emcp_v20_quota (account TEXT NOT NULL, day TEXT NOT NULL, used INTEGER NOT NULL, PRIMARY KEY(account,day))'),
    db.prepare('CREATE TABLE IF NOT EXISTS emcp_v20_backoff (account TEXT PRIMARY KEY, until_ms INTEGER NOT NULL)')
  ]);
  if(result.some(x=>!x.success))throw Error('Quota migration failed');
}
export function quotaFetch(db:Database,account:string,request:typeof fetch=fetch,now:()=>number=Date.now,receiptStorage=false):typeof fetch{
  return async(input,init)=>{
    const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
    const method=(init?.method??'GET').toUpperCase();
    // This transport is exclusively for the official provider adapter. No
    // externally supplied URLs, redirects, payments or attachment upload.
    const allowedGet=/^\/api\/v3\.0\/(get_current_user|get_groups|get_friends|get_notifications|get_categories|get_currencies|get_comments|get_friend\/[1-9]\d*|get_group\/[1-9]\d*|get_expenses|get_expense\/[1-9]\d*)$/;
    const allowedPost=/^\/api\/v3\.0\/(create_expense|create_comment|delete_comment\/[1-9]\d*|(?:update_expense|delete_expense|undelete_expense)\/[1-9]\d*)$/;
    const storage=receiptStorage&&method==='GET'&&url.origin==='https://splitwise.s3.amazonaws.com'&&/^\/uploads\/expense\/receipt\/[1-9]\d{0,15}\/[A-Za-z0-9_.-]+$/.test(url.pathname)&&!init?.body&&!new Headers(init?.headers).has('authorization')&&!new Headers(init?.headers).has('cookie');
    if(url.username||url.password||url.hash||!(receiptStorage?storage:url.origin==='https://secure.splitwise.com'&&(method==='GET'&&allowedGet.test(url.pathname)||method==='POST'&&allowedPost.test(url.pathname))))throw Error('Provider endpoint unavailable');
    const ts=now(),day=new Date(ts).toISOString().slice(0,10);
    let permitted=false;
    try{
      // One SQLite statement atomically claims one request across concurrent
      // instances. Check backoff within the same statement. Count attempts,
      // not just successes. A failure here is definitely before fetch.
      const claim=await db.prepare('INSERT INTO emcp_v20_quota(account,day,used) SELECT ?,?,1 WHERE NOT EXISTS (SELECT 1 FROM emcp_v20_backoff WHERE account=? AND until_ms>?) ON CONFLICT(account,day) DO UPDATE SET used=used+1 WHERE used<?').bind(account,day,account,ts,DAILY_LIMIT).run();
      permitted=claim.success&&claim.meta.changes===1;
    }catch{/* fail closed before network dispatch */}
    if(!permitted){if(method==='POST')throw new ConfirmedWriteNotApplied();throw Error('Provider request budget unavailable');}
    const res=await request(url,{...init,method,redirect:'error',...(receiptStorage?{credentials:'omit' as const}:{})});
    if(res.status===429){
      const raw=res.headers.get('retry-after')??'';
      const delay=/^\d+$/.test(raw)?Number(raw)*1000:Date.parse(raw)-ts;
      const nextDay=Date.parse(day+'T00:00:00Z')+86400000;
      const until=Math.max(nextDay,Number.isFinite(delay)?ts+delay:nextDay);
      const saved=await db.prepare('INSERT INTO emcp_v20_backoff VALUES(?,?) ON CONFLICT(account) DO UPDATE SET until_ms=MAX(until_ms,excluded.until_ms)').bind(account,until).run();
      if(!saved.success)throw Error('Provider backoff persistence failed');
    }
    return res; // Never retry a request, including 429 or network errors.
  };
}
export async function quotaStatus(db:Database,account:string,now=Date.now()){
  const day=new Date(now).toISOString().slice(0,10);
  const row=await db.prepare('SELECT used FROM emcp_v20_quota WHERE account=? AND day=?').bind(account,day).first<{used:number}>();
  const block=await db.prepare('SELECT until_ms FROM emcp_v20_backoff WHERE account=?').bind(account).first<{until_ms:number}>();
  return {day,used:row?.used??0,limit:DAILY_LIMIT,backoffUntil:block&&block.until_ms>now?new Date(block.until_ms).toISOString():null};
}
