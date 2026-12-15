import { createHash } from 'node:crypto';
import { validate,matches } from './domain.ts';
import type { Draft,ExpenseProvider } from './domain.ts';
import { Store } from './store.ts';
export class ExpenseService {
  readonly provider:ExpenseProvider;readonly store:Store;
  constructor(provider:ExpenseProvider,store:Store){this.provider=provider;this.store=store;}
  async scope(){return `${this.provider.id}:${await this.provider.accountId()}`;}
  async preview(d:Draft){if(d.repeatInterval!==undefined)throw Error('Recurrence requires the gated Site workflow');const scope=await this.scope();return this.store.preview(scope,validate(d));}
  async status(id:string){const o=this.store.get(id);if(!o||o.scope!==await this.scope())throw new Error('Operation not found for this account');return o;}
  // Intentionally only called by local interactive approval CLI, not an MCP tool.
  async execute(id:string,approvedHash:string){const o=await this.status(id);if(o.hash!==approvedHash||createHash('sha256').update(o.payload).digest('hex')!==approvedHash)throw new Error('Approved payload changed');if(o.state!=='previewed')return o;
    // Revalidate legacy drafts before any remote submission, without changing approved bytes.
    const validated=validate(JSON.parse(o.payload));if(validated.repeatInterval!==undefined)throw Error('Recurrence requires the gated Site workflow');
    if(!this.store.transition(id,'previewed','sending'))return this.store.get(id)!;
    const marker=`[expense-mcp:${id}]`,draft=JSON.parse(o.payload) as Draft;
    let remoteId:string|null=null;
    try{remoteId=await this.provider.createExpense(draft,marker);this.store.rememberRemoteId(id,remoteId);const actual=await this.provider.getExpense(remoteId);if(actual.id!==remoteId||!matches(draft,actual,marker))throw new Error('Read-back mismatch');this.store.transition(id,'sending','verified',remoteId);}
    catch{this.store.transition(id,'sending','unknown',remoteId);}
    return this.store.get(id)!;
  }
  async reconcile(id:string,remoteId:string){const o=await this.status(id);if(o.state!=='unknown'&&o.state!=='sending')return o;if(o.remote_id&&o.remote_id!==remoteId)throw Error('Recorded remote ID differs');if(createHash('sha256').update(o.payload).digest('hex')!==o.hash)throw Error('Operation integrity failure');const actual=await this.provider.getExpense(remoteId);if(actual.id!==remoteId||!matches(JSON.parse(o.payload),actual,`[expense-mcp:${id}]`))throw new Error('Candidate does not match original operation');this.store.transition(id,o.state,'verified',remoteId);return this.store.get(id)!;}
}
