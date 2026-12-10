import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import { mkdirSync, closeSync, openSync, lstatSync, realpathSync } from 'node:fs';
import { dirname,isAbsolute,relative,resolve,sep } from 'node:path';
import {fileURLToPath} from 'node:url';
import type { Draft } from './domain.ts';
export type State='previewed'|'sending'|'unknown'|'verified';
export type Operation={id:string;scope:string;source_ref:string;payload:string;hash:string;state:State;remote_id:string|null;created:number;updated:number};
function within(root:string,path:string){const rel=relative(root,path);return rel===''||(!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep));}
function privateEntry(path:string,directory=false){
  const st=lstatSync(path);
  if(st.isSymbolicLink()||(directory?!st.isDirectory():!st.isFile()||st.nlink!==1)||(process.getuid!==undefined&&st.uid!==process.getuid())||(process.platform!=='win32'&&(st.mode&0o077)!==0))throw Error('Runtime storage requires owner-only real files and directory');
}
function privateDatabase(path:string){
  if(!isAbsolute(path))throw Error('Database path must be absolute');
  const project=realpathSync(fileURLToPath(new URL('..',import.meta.url)));
  if(within(project,resolve(path)))throw Error('Database must be outside project checkout');
  mkdirSync(dirname(path),{recursive:true,mode:0o700});
  privateEntry(dirname(path),true);
  if(within(project,realpathSync(dirname(path))))throw Error('Database must be outside project checkout');
  try{closeSync(openSync(path,'wx',0o600));}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
  privateEntry(path);
  for(const suffix of ['-wal','-shm','-journal']){
    try{privateEntry(path+suffix);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  }
}
export class Store {
  readonly db:DatabaseSync;
  constructor(path:string){
    if(path!==':memory:')privateDatabase(path);
    this.db=new DatabaseSync(path);this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY,scope TEXT NOT NULL,source_ref TEXT NOT NULL,payload TEXT NOT NULL,hash TEXT NOT NULL,state TEXT NOT NULL,remote_id TEXT,created INTEGER NOT NULL,updated INTEGER NOT NULL,UNIQUE(scope,source_ref));
    CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,operation_id TEXT NOT NULL,state TEXT NOT NULL,at INTEGER NOT NULL);`);
  }
  close(){this.db.close();}
  get(id:string):Operation|undefined{return this.db.prepare('SELECT * FROM operations WHERE id=?').get(id) as Operation|undefined;}
  private transaction<T>(f:()=>T):T{this.db.exec('BEGIN IMMEDIATE');try{const x=f();this.db.exec('COMMIT');return x;}catch(e){this.db.exec('ROLLBACK');throw e;}}
  preview(scope:string,d:Draft):Operation{return this.transaction(()=>{const payload=JSON.stringify(d),hash=createHash('sha256').update(payload).digest('hex');const existing=this.db.prepare('SELECT * FROM operations WHERE scope=? AND source_ref=?').get(scope,d.sourceRef) as Operation|undefined;if(existing){if(existing.hash!==hash)throw new Error('Source reference already reserved with different contents; manual review required');return existing;}const id=randomUUID(),now=Date.now();this.db.prepare('INSERT INTO operations VALUES(?,?,?,?,?,?,?,?,?)').run(id,scope,d.sourceRef,payload,hash,'previewed',null,now,now);this.db.prepare('INSERT INTO events(operation_id,state,at) VALUES(?,?,?)').run(id,'previewed',now);return this.get(id)!;});}
  transition(id:string,from:State,to:State,remoteId:string|null=null):boolean{return this.transaction(()=>{const now=Date.now();const result=this.db.prepare('UPDATE operations SET state=?,remote_id=COALESCE(?,remote_id),updated=? WHERE id=? AND state=?').run(to,remoteId,now,id,from);if(result.changes!==1)return false;this.db.prepare('INSERT INTO events(operation_id,state,at) VALUES(?,?,?)').run(id,to,now);return true;});}
  rememberRemoteId(id:string,remoteId:string){this.db.prepare("UPDATE operations SET remote_id=?,updated=? WHERE id=? AND state='sending'").run(remoteId,Date.now(),id);}
  events(id:string){return this.db.prepare('SELECT state,at FROM events WHERE operation_id=? ORDER BY seq').all(id);}
}
