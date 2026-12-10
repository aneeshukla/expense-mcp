import type { Expense, ExpenseProvider } from './domain.ts';
import { Store } from './store.ts';
import { randomUUID } from 'node:crypto';
type SyncState={generation:string;watermark:string;synced_at:string};
export class ExpenseCache {
  readonly store:Store;
  constructor(store:Store){
    this.store=store;
    store.db.exec(`CREATE TABLE IF NOT EXISTS cached_expenses(scope TEXT NOT NULL,group_id TEXT NOT NULL,expense_id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(scope,group_id,expense_id));
    CREATE TABLE IF NOT EXISTS cache_sync(scope TEXT NOT NULL,group_id TEXT NOT NULL,generation TEXT NOT NULL,watermark TEXT NOT NULL,synced_at TEXT NOT NULL,PRIMARY KEY(scope,group_id));`);
  }
  state(scope:string,groupId:string){return this.store.db.prepare('SELECT generation,watermark,synced_at FROM cache_sync WHERE scope=? AND group_id=?').get(scope,groupId) as SyncState|undefined;}
  list(scope:string,groupId:string,offset=0,limit=20){
    if(!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>100)throw Error('Invalid page');
    const state=this.state(scope,groupId);
    const rows=this.store.db.prepare('SELECT payload FROM cached_expenses WHERE scope=? AND group_id=? ORDER BY expense_id LIMIT ? OFFSET ?').all(scope,groupId,limit+1,offset) as {payload:string}[];
    return {expenses:rows.slice(0,limit).map(r=>JSON.parse(r.payload) as Expense),lastSuccessfulSync:state?.synced_at??null,watermark:state?.watermark??null,nextOffset:rows.length>limit?offset+limit:null};
  }
  commit(scope:string,groupId:string,previous:SyncState|undefined,rows:Expense[],started:string,full:boolean){
    const db=this.store.db;db.exec('BEGIN IMMEDIATE');
    try{
      if(this.state(scope,groupId)?.generation!==previous?.generation)throw Error('Another sync finished first; refresh and retry');
      if(full)db.prepare('DELETE FROM cached_expenses WHERE scope=? AND group_id=?').run(scope,groupId);
      const remove=db.prepare('DELETE FROM cached_expenses WHERE scope=? AND group_id=? AND expense_id=?');
      const upsert=db.prepare('INSERT INTO cached_expenses VALUES(?,?,?,?) ON CONFLICT(scope,group_id,expense_id) DO UPDATE SET payload=excluded.payload');
      for(const row of rows){if(row.groupId!==groupId)continue;if(row.deleted)remove.run(scope,groupId,row.id);else upsert.run(scope,groupId,row.id,JSON.stringify(row));}
      const watermark=new Date(Date.parse(started)-60000).toISOString();
      db.prepare('INSERT INTO cache_sync VALUES(?,?,?,?,?) ON CONFLICT(scope,group_id) DO UPDATE SET generation=excluded.generation,watermark=excluded.watermark,synced_at=excluded.synced_at').run(scope,groupId,randomUUID(),watermark,started);
      db.exec('COMMIT');return {lastSuccessfulSync:started,watermark};
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
}
export async function syncExpenses(provider:ExpenseProvider,cache:ExpenseCache,groupId:string,full=false,maxPages=100){
  if(!groupId||!Number.isInteger(maxPages)||maxPages<1||maxPages>100)throw Error('Invalid sync bounds');
  const scope=provider.id+':'+await provider.accountId(),previous=cache.state(scope,groupId),started=new Date().toISOString();
  full=full||!previous;
  const rows:Expense[]=[];let offset=0;
  for(let page=0;page<maxPages;page++){
    const batch=await provider.listExpenses({groupId,limit:100,offset,updatedAfter:full?undefined:previous?.watermark,updatedBefore:started});
    if(batch.length>100)throw Error('Provider exceeded page size');
    rows.push(...batch);offset+=batch.length;
    if(batch.length<100){
      const state=cache.commit(scope,groupId,previous,rows,started,full);
      return {mode:full?'full':'incremental',complete:true,scanned:rows.length,...state};
    }
  }
  return {mode:full?'full':'incremental',complete:false,scanned:rows.length,lastSuccessfulSync:previous?.synced_at??null,watermark:previous?.watermark??null,warning:'Scan cap reached; cache and watermark unchanged. Full histories exceeding the cap need a future resumable sync.'};
}
