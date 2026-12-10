import {createHash,randomUUID} from 'node:crypto';
import {ExpenseService} from './service.ts';
import {checkDuplicates,similarity} from './search.ts';
import type {Draft} from './domain.ts';
type Member={id:string;hash:string};
type Batch={id:string;scope:string;payload:string;hash:string};
type ReviewEntry={id:string;hash:string;state:string;draft:Draft;duplicates:Awaited<ReturnType<typeof checkDuplicates>>['candidates']};
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export class BatchService{
  readonly service:ExpenseService;
  constructor(service:ExpenseService){this.service=service;service.store.db.exec('CREATE TABLE IF NOT EXISTS batches(id TEXT PRIMARY KEY,scope TEXT NOT NULL,payload TEXT NOT NULL,hash TEXT NOT NULL,UNIQUE(scope,hash));');}
  async preview(ids:string[]){
    if(!Array.isArray(ids)||ids.length<1||ids.length>20||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||!id||id.length>128))throw Error('Provide 1–20 distinct existing operation IDs');
    const scope=await this.service.scope(),members:Member[]=[];
    for(const id of ids){const op=await this.service.status(id);if(op.scope!==scope||op.state!=='previewed')throw Error('Only unsent previews may be added');members.push({id,hash:op.hash});}
    const payload=JSON.stringify(members),hash=digest(members),db=this.service.store.db;
    db.prepare('INSERT OR IGNORE INTO batches VALUES(?,?,?,?)').run(randomUUID(),scope,payload,hash);
    const batch=db.prepare('SELECT * FROM batches WHERE scope=? AND hash=?').get(scope,hash) as Batch;
    return {id:batch.id,members};
  }
  private async get(id:string){
    const batch=this.service.store.db.prepare('SELECT * FROM batches WHERE id=?').get(id) as Batch|undefined;
    if(!batch||batch.scope!==await this.service.scope())throw Error('Batch not found for account');
    const members=JSON.parse(batch.payload) as Member[];
    if(digest(members)!==batch.hash)throw Error('Batch integrity failure');
    return {batch,members};
  }
  async status(id:string){
    const {members}=await this.get(id),items=[];
    for(const member of members){const op=await this.service.status(member.id);if(op.hash!==member.hash)throw Error('Operation payload changed');items.push({id:op.id,state:op.state,remoteId:op.remote_id});}
    return {id,items,complete:items.every(x=>x.state==='verified')};
  }
  async review(id:string){
    const {batch,members}=await this.get(id),entries:ReviewEntry[]=[];
    for(const member of members){
      const op=await this.service.status(member.id);
      if(op.hash!==member.hash)throw Error('Operation payload changed');
      if(op.state!=='previewed'&&op.state!=='verified')throw Error('Batch blocked by an unresolved operation');
      const draft=JSON.parse(op.payload) as Draft;
      const scan=op.state==='previewed'?await checkDuplicates(this.service.provider,draft):null;
      if(scan&&!scan.complete)throw Error('Incomplete duplicate scan; no batch writes allowed');
      entries.push({id:op.id,hash:op.hash,state:op.state,draft,duplicates:scan?.candidates??[]});
    }
    const withinBatch:{first:string;second:string}[]=[];
    for(let i=0;i<entries.length;i++)for(let j=i+1;j<entries.length;j++){
      const a=entries[i].draft,b=entries[j].draft;
      if(a.groupId===b.groupId&&a.currency===b.currency&&a.amount===b.amount&&Math.abs(Date.parse(a.date)-Date.parse(b.date))<=7*86400000&&similarity(a.description,b.description)>=0.7)withinBatch.push({first:entries[i].id,second:entries[j].id});
    }
    return {id,hash:batch.hash,entries,withinBatch};
  }
  // Only the interactive local CLI can call this after showing the entire review.
  async execute(review:Awaited<ReturnType<BatchService['review']>>){
    const {batch,members}=await this.get(review.id);
    if(batch.hash!==review.hash||review.entries.length!==members.length||members.some((m,i)=>m.id!==review.entries[i].id||m.hash!==review.entries[i].hash))throw Error('Approval does not match batch');
    const stop=(reason:string)=>this.status(review.id).then(s=>({...s,stopped:reason}));
    const candidateHash=(entries:ReviewEntry['duplicates'])=>digest([...entries].sort((a,b)=>a.expense.id.localeCompare(b.expense.id)));
    for(const entry of review.entries){
      const op=await this.service.status(entry.id);
      if(op.hash!==entry.hash)throw Error('Operation payload changed');
      if(op.state==='verified')continue;
      if(op.state!=='previewed')return stop('Unresolved operation; nothing further submitted');
      // New candidates (including earlier members of this batch) need a new review.
      try{
        const scan=await checkDuplicates(this.service.provider,JSON.parse(op.payload));
        if(!scan.complete||candidateHash(scan.candidates)!==candidateHash(entry.duplicates))return stop('Duplicate candidates changed or scan incomplete; review again');
      }catch{return stop('Duplicate scan failed; review again');}
      const result=await this.service.execute(op.id,op.hash);
      if(result.state!=='verified')return stop('Operation not verified; nothing further submitted');
    }
    return {...await this.status(review.id),stopped:null};
  }
}
