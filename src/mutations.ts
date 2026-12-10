import {createHash,randomUUID} from 'node:crypto';
import {cents,money,validate} from './domain.ts';
import type {Expense,ExpenseProvider,Share} from './domain.ts';
import {Store} from './store.ts';
import {verifyLocalReceipt} from './local-receipt.ts';
import type {ReceiptMeta,LoadedReceipt} from './local-receipt.ts';

export type Patch={description?:string;amount?:string;shares?:Share[]};
export type Change={kind:'update';patch:Patch}|{kind:'delete'}|{kind:'restore'}|{kind:'attach';receipt:ReceiptMeta};
type State='previewed'|'sending'|'unknown'|'verified'|'stale'|'cancelled';
type Snapshot={id:string;description:string;amount:string;currency:string;date:string;groupId:string;notes:string;deleted:boolean;shares:Share[];updatedAt:string;payment:boolean;hasReceipt?:boolean};
type Plan={before:Snapshot;after:Snapshot;change:Change};
type Row={id:string;scope:string;target:string;payload:string;hash:string;state:State;created:number;updated:number};
function snapshot(e:Expense):Snapshot{
  if(!e||!e.id||!e.updatedAt||!Number.isFinite(Date.parse(e.updatedAt))||typeof e.payment!=='boolean'||typeof e.deleted!=='boolean')throw Error('Missing provider revision or payment classification');
  if(e.payment)throw Error('Payment/settlement mutations are not supported');
  const d=validate({sourceRef:'snapshot',description:e.description,amount:e.amount,currency:e.currency,date:new Date(e.date).toISOString(),groupId:e.groupId,shares:e.shares});
  return {id:e.id,description:e.description,amount:d.amount,currency:d.currency,date:d.date,groupId:d.groupId,notes:e.notes,deleted:e.deleted,shares:d.shares,updatedAt:new Date(e.updatedAt).toISOString(),payment:e.payment,hasReceipt:e.hasReceipt};
}
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
function same(a:Snapshot,b:Snapshot,revision=true){const {updatedAt:ar,...av}=a,{updatedAt:br,...bv}=b;return JSON.stringify(av)===JSON.stringify(bv)&&(!revision||ar===br);}
function plan(before:Snapshot,change:Change):Plan{
  const after={...before};
  if(change.kind==='update'){
    if(before.deleted)throw Error('Cannot edit a deleted expense');
    const p=change.patch;
    if(!p||Object.keys(p).some(k=>!['description','amount','shares'].includes(k)))throw Error('Unsupported patch');
    if((p.amount===undefined)!==(p.shares===undefined))throw Error('Amount and full shares must be provided together');
    if(p.description!==undefined){if(typeof p.description!=='string'||!p.description.trim()||p.description.length>255)throw Error('Invalid description');after.description=p.description.trim();}
    if(p.amount!==undefined&&p.shares!==undefined){
      const d=validate({sourceRef:'update',description:after.description,amount:p.amount,currency:before.currency,date:before.date,groupId:before.groupId,shares:p.shares});
      if(JSON.stringify(d.shares.map(s=>s.userId))!==JSON.stringify(before.shares.map(s=>s.userId)))throw Error('Changing participants is not supported');
      after.amount=money(cents(d.amount));after.shares=d.shares;
    }
    const patch:Patch={};
    if(after.description!==before.description)patch.description=after.description;
    if(after.amount!==before.amount||JSON.stringify(after.shares)!==JSON.stringify(before.shares)){patch.amount=after.amount;patch.shares=after.shares;}
    if(!Object.keys(patch).length)throw Error('No effective changes');
    change={kind:'update',patch};
  }else if(change.kind==='delete'){if(before.deleted)throw Error('Already deleted');after.deleted=true;}
  else if(change.kind==='restore'){if(!before.deleted)throw Error('Expense is not deleted');after.deleted=false;}
  else if(change.kind==='attach'){if(before.deleted||before.hasReceipt!==false)throw Error('First attachment only, existing receipt status must be known');const m=change.receipt;if(!m||! /^[a-f0-9]{64}$/.test(m.sha256)||!Number.isInteger(m.size)||m.size<1||m.size>10*1024*1024||!['application/pdf','image/png','image/jpeg','image/gif'].includes(m.mimeType))throw Error('Invalid receipt identity');after.hasReceipt=true;}
  else throw Error('Unsupported mutation');
  return {before,after,change};
}
export class MutationService{
  readonly store:Store;readonly provider:ExpenseProvider;
  constructor(provider:ExpenseProvider,store:Store){this.provider=provider;this.store=store;
    store.db.exec('CREATE TABLE IF NOT EXISTS mutations(id TEXT PRIMARY KEY,scope TEXT NOT NULL,target TEXT NOT NULL,payload TEXT NOT NULL,hash TEXT NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL); CREATE UNIQUE INDEX IF NOT EXISTS mutation_target_active ON mutations(scope,target) WHERE state IN (\'previewed\',\'sending\',\'unknown\'); CREATE TABLE IF NOT EXISTS mutation_events(seq INTEGER PRIMARY KEY,mutation_id TEXT NOT NULL,state TEXT NOT NULL,at INTEGER NOT NULL);');
  }
  async scope(){return this.provider.id+':'+await this.provider.accountId();}
  private tx<T>(f:()=>T):T{const db=this.store.db;db.exec('BEGIN IMMEDIATE');try{const v=f();db.exec('COMMIT');return v;}catch(e){db.exec('ROLLBACK');throw e;}}
  private row(id:string){return this.store.db.prepare('SELECT * FROM mutations WHERE id=?').get(id) as Row|undefined;}
  private event(id:string,state:State,now:number){this.store.db.prepare('INSERT INTO mutation_events(mutation_id,state,at) VALUES(?,?,?)').run(id,state,now);}
  async status(id:string){const o=this.row(id);if(!o||o.scope!==await this.scope())throw Error('Mutation not found for account');return o;}
  async preview(target:string,change:Change){
    if(!target||target.length>128)throw Error('Invalid expense ID');
    if((change.kind==='update'&&!this.provider.updateExpense)||(change.kind==='delete'&&!this.provider.deleteExpense)||(change.kind==='restore'&&!this.provider.restoreExpense)||(change.kind==='attach'&&!this.provider.attachReceipt))throw Error('Provider does not support mutation');
    const scope=await this.scope(),before=snapshot(await this.provider.getExpense(target));if(before.id!==target)throw Error('Wrong target');
    const payload=JSON.stringify(plan(before,change)),hash=digest(payload);
    return this.tx(()=>{const active=this.store.db.prepare("SELECT * FROM mutations WHERE scope=? AND target=? AND state IN ('previewed','sending','unknown')").get(scope,target) as Row|undefined;
      if(active){if(active.hash===hash)return active;throw Error('Another mutation is active for this target; resolve it first');}
      const now=Date.now(),id=randomUUID();this.store.db.prepare('INSERT INTO mutations VALUES(?,?,?,?,?,?,?,?)').run(id,scope,target,payload,hash,'previewed',now,now);this.event(id,'previewed',now);return this.row(id)!;});
  }
  private transition(id:string,from:State,to:State){return this.tx(()=>{const now=Date.now(),x=this.store.db.prepare('UPDATE mutations SET state=?,updated=? WHERE id=? AND state=?').run(to,now,id,from);if(x.changes!==1)return false;this.event(id,to,now);return true;});}
  async cancel(id:string){const o=await this.status(id);if(o.state!=='previewed')throw Error('Only unsent previews can be cancelled');this.transition(id,'previewed','cancelled');return this.row(id)!;}
  // Only invoked by the trusted local interactive CLI, never by MCP.
  async execute(id:string,hash:string,receipt?:LoadedReceipt){
    const o=await this.status(id);if(o.hash!==hash||digest(o.payload)!==hash)throw Error('Approval does not match immutable plan');if(o.state!=='previewed')return o;
    const p=JSON.parse(o.payload) as Plan;
    if(p.change.kind==='attach'&&(!receipt||!verifyLocalReceipt(receipt,p.change.receipt)))throw Error('Receipt bytes do not match reviewed identity');
    const current=snapshot(await this.provider.getExpense(o.target));
    if(!same(p.before,current)){this.transition(id,'previewed','stale');return this.row(id)!;}
    if(!this.transition(id,'previewed','sending'))return this.row(id)!;
    try{
      if(p.change.kind==='update'){if(!this.provider.updateExpense)throw Error('Unsupported');await this.provider.updateExpense(o.target,p.change.patch);}
      else if(p.change.kind==='delete'){if(!this.provider.deleteExpense)throw Error('Unsupported');await this.provider.deleteExpense(o.target);}
      else if(p.change.kind==='restore'){if(!this.provider.restoreExpense)throw Error('Unsupported');await this.provider.restoreExpense(o.target);}
      else{if(!this.provider.attachReceipt||!receipt)throw Error('Unsupported');await this.provider.attachReceipt(o.target,receipt);}
      const actual=snapshot(await this.provider.getExpense(o.target));
      if(!same(p.after,actual,false))throw Error('Read-back mismatch');
      this.transition(id,'sending','verified');
    }catch{this.transition(id,'sending','unknown');}
    return this.row(id)!;
  }
  async reconcile(id:string,interruptedProcessStopped=false){
    const o=await this.status(id);if(o.state!=='unknown'&&!(o.state==='sending'&&interruptedProcessStopped))throw Error('Uncertain outcome requires review; interrupted sender must be stopped');
    if(digest(o.payload)!==o.hash)throw Error('Mutation integrity failure');
    const p=JSON.parse(o.payload) as Plan;
    if(p.change.kind==='attach')throw Error('Receipt presence alone cannot reconcile an ambiguous upload; manual review required');
    if(!same(p.after,snapshot(await this.provider.getExpense(o.target)),false))throw Error('Desired state not observed; no retry permitted');
    this.transition(id,o.state,'verified');return this.row(id)!;
  }
}
