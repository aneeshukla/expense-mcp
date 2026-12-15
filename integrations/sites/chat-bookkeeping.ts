// v14: chat-friendly verified receipts over the existing v12 execution journal.
// This module does not implement or assume a native ChatGPT approval protocol.
// The private host MUST authenticate and authorize the exact action, using trusted
// runtime evidence or a genuine owner-operated review. Never accept model flags.
import {SiteExecutionAdapter} from './live-adapter.ts';
import type {Database,Host} from './live-adapter.ts';
import {prepareCreate,prepareBatch,planDigest} from './expense-plans.ts';
import type {Plan} from './expense-plans.ts';
import type {Draft,Expense,ExpenseProvider,ExpenseComment,ReceiptImageMeta} from '../../src/domain.ts';
import {validate} from '../../src/domain.ts';

type Identity=Awaited<ReturnType<Host['requireOwner']>>;
type Review=Awaited<ReturnType<SiteExecutionAdapter['review']>>;
type Status=Awaited<ReturnType<SiteExecutionAdapter['status']>>;
export interface NativeCreateHost extends Host {
  // Server-owned callback; validate actual native authorization of the complete
  // canonical plan, owner/account, expiry and request nonce, consume it once.
  // If native evidence is unavailable, return false (NOT merely authenticated).
  consumeNativeCreateApproval(plan:Plan,identity:Identity):Promise<boolean>;
}
// A private owner may grant this authenticated MCP connection narrowly scoped
// bookkeeping authority. This is a standing access-control decision, NOT proof
// that a particular chat message or confirmation was received.
export interface DelegatedWriteHost extends Host {
  ownerDelegationEnabled(identity:Identity):Promise<boolean>;
}
export type Receipt={expenseId:string;description:string;amount:string;currency:string;date:string;groupId:string;deleted:boolean;shares:{userId:string;paid:string;owed:string}[]};
export type ChatResult={operationId:string;state:string;verified:boolean;items:{index:number;state:string;receipt?:Receipt;commentReceipt?:ExpenseComment;attachmentReceipt?:ReceiptImageMeta;remoteId?:string;failureCode?:string;duplicateCandidateId?:string;retryable?:boolean}[];message:string};

function receipt(e:Expense):Receipt{
  if(e.payment!==false||typeof e.deleted!=='boolean'||!e.id)throw Error('Unverified expense');
  const d=validate({sourceRef:'receipt',description:e.description,amount:e.amount,currency:e.currency,date:new Date(e.date).toISOString(),groupId:e.groupId,shares:e.shares});
  return {expenseId:e.id,description:d.description,amount:d.amount,currency:d.currency,date:d.date,groupId:d.groupId,deleted:e.deleted,shares:d.shares};
}
function trackedProvider(provider:ExpenseProvider){
  const actual=new Map<string,Expense>();
  const wrapped=new Proxy(provider,{get(target,key){
    if(key==='getExpense')return async(id:string)=>{const e=await target.getExpense(id);if(e.id!==id)throw Error('Provider returned wrong target');actual.set(id,structuredClone(e));return e;};
    const v=Reflect.get(target,key,target);return typeof v==='function'?v.bind(target):v;
  }});
  return {wrapped,actual};
}
function result(s:Status,actual:Map<string,Expense>):ChatResult{
  const items=s.items.map(i=>{
    const item:ChatResult['items'][number]={index:i.index,state:i.state,remoteId:i.remoteId,
      failureCode:i.failureCode,duplicateCandidateId:i.duplicateCandidateId,
      retryable:['blocked','partial'].includes(s.state)&&i.state==='pending'&&!i.remoteId&&i.failureCode!=='possible_duplicate'&&i.failureCode!=='duplicate_source'};
    // Never display a requested draft or pre-write snapshot as the actual result.
    if(i.state==='verified'&&i.attachmentReceipt)item.attachmentReceipt=i.attachmentReceipt;
    if(i.state==='verified'&&i.commentReceipt)item.commentReceipt=i.commentReceipt;
    else if(i.state==='verified'&&i.remoteId&&actual.has(i.remoteId)){
      try{item.receipt=receipt(actual.get(i.remoteId)!);}catch{/* Missing receipt is not fabricated. */}
    }
    return item;
  });
  const verified=s.state==='verified'&&items.length>0&&items.every(i=>i.state==='verified'&&(i.receipt||i.commentReceipt));
  const message=verified?'Expense change completed and independently read back from Splitwise.'
    :s.state==='unknown'||s.state==='sending'?'Outcome uncertain. Do not retry; use read-only reconciliation.'
    :s.state==='verified'?'Previously verified operation; fresh receipt unavailable in this invocation.'
    :s.state==='partial'?'Batch partially completed. No unverified item is reported as successful.'
    :s.items.some(i=>i.failureCode==='duplicate_source')?'Source already recorded. Do not resubmit.'
    :s.items.some(i=>i.failureCode==='possible_duplicate')?'Possible duplicate. Inspect the candidate and original evidence before any new attempt.'
    :s.state==='blocked'?'No write applied. Resolve the stated preflight failure and stage a fresh plan for approval.'
    :'No successful change verified in this invocation.';
  return {operationId:s.id,state:s.state,verified,items,message};
}
export class ChatBookkeeping {
  private db:Database;private provider:ExpenseProvider;private host:Host;
  constructor(db:Database,provider:ExpenseProvider,host:Host){this.db=db;this.provider=provider;this.host=host;}
  // Pure owner-scoped journal retrieval for resuming in another chat. No
  // provider requests, approval consumption, staging, cancellation or mutation.
  async getBookkeepingPlan(operationId:string,delegated:DelegatedWriteHost){
    const identity=await this.host.requireOwner(),other=await delegated.requireOwner();
    if(!identity.owner||!identity.account||identity.owner!==other.owner||identity.account!==other.account)throw Error('Owner mismatch');
    const scoped:Host={
      requireOwner:async()=>{
        const current=await this.host.requireOwner();
        if(current.owner!==identity.owner||current.account!==identity.account)throw Error('Owner mismatch');
        return current;
      },
      writesEnabled:()=>this.host.writesEnabled(),
      verifyOwnerReview:async()=>false
    };
    const a=new SiteExecutionAdapter(this.db,this.provider,scoped);
    const snapshot=await a.getBookkeepingPlan(operationId);
    // Do not disclose the plan if the authenticated connection changed.
    const current=await this.host.requireOwner(),currentDelegated=await delegated.requireOwner();
    if(current.owner!==identity.owner||current.account!==identity.account||currentDelegated.owner!==identity.owner||currentDelegated.account!==identity.account)throw Error('Owner mismatch');
    const enabled=await delegated.writesEnabled()&&await delegated.ownerDelegationEnabled(identity);
    const expired=snapshot.expired||Date.now()>=Date.parse(snapshot.expiresAt);
    const reason=snapshot.state==='previewed'&&expired?'preview_expired'
      :snapshot.eligibleForReview&&!enabled?'delegation_unavailable':snapshot.reason;
    return {...snapshot,expired,reason,eligibleForReview:reason==='fresh_approval_required',
      approvalRequired:true,executionEligibility:'advisory_only' as const};
  }
  // Existing staged update/delete/restore/create/batch: invoke only through a
  // trusted owner action. v12 still validates the exact persisted review and CAS.
  async executeReviewed(operationId:string,digest:string):Promise<ChatResult>{
    const {wrapped,actual}=trackedProvider(this.provider);
    const a=new SiteExecutionAdapter(this.db,wrapped,this.host);
    const reviewed=await a.review(operationId);
    if(reviewed.digest!==digest)throw Error('Review changed');
    const s=await a.approveAndExecute(operationId);
    return result(s,actual);
  }
  // The exact staged plan must be passed to this write action so the client can
  // show the actual change rather than an opaque operation ID. The private
  // host owns delegation settings and authentication; model args cannot enable it.
  async executeDelegated(operationId:string,expectedPlan:Plan,delegated:DelegatedWriteHost):Promise<ChatResult>{
    const identity=await this.host.requireOwner();
    const other=await delegated.requireOwner();
    if(!identity.owner||!identity.account||identity.owner!==other.owner||identity.account!==other.account)throw Error('Owner mismatch');
    const permitted=async()=>{
      const current=await delegated.requireOwner();
      return current.owner===identity.owner&&current.account===identity.account&&await this.host.writesEnabled()&&await delegated.writesEnabled()&&await delegated.ownerDelegationEnabled(identity);
    };
    if(!await permitted())throw Error('Owner delegation disabled');
    const scoped:Host={
      requireOwner:()=>this.host.requireOwner(),
      writesEnabled:permitted,
      recurrenceEnabled:()=>this.host.recurrenceEnabled?.()??Promise.resolve(false),
      receiptUploadEnabled:()=>this.host.receiptUploadEnabled?.()??Promise.resolve(false),
      commentDeletionEnabled:()=>this.host.commentDeletionEnabled?.()??Promise.resolve(false),
      verifyOwnerReview:async()=>false // Never fabricate a human review.
    };
    const {wrapped,actual}=trackedProvider(this.provider);
    const a=new SiteExecutionAdapter(this.db,wrapped,scoped);
    const reviewed=await a.review(operationId);
    // Sort object keys only. Array order, field types and every field value must
    // match the immutable staged plan. Never execute the caller's payload.
    const canonical=(v:unknown):string=>{
      if(v===null||typeof v==='string'||typeof v==='boolean'||typeof v==='number')return JSON.stringify(v);
      if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';
      if(typeof v==='object'&&v!==null){const o=v as Record<string,unknown>;return '{'+Object.keys(o).sort().map(k=>JSON.stringify(k)+':'+canonical(o[k])).join(',')+'}';}
      throw Error('Non-JSON plan');
    };
    const expected=canonical(reviewed.plan);
    if(canonical(expectedPlan)!==expected)throw Error('Plan changed');
    const s=await a.executeWithOwnerDelegation(operationId,reviewed.digest,async(r,i)=>
      i.owner===identity.owner&&i.account===identity.account&&r.id===reviewed.id&&r.digest===reviewed.digest&&r.expires===reviewed.expires&&Date.now()<r.expires&&canonical(r.plan)===expected&&await permitted());
    return result(s,actual);
  }
  // Optional direct create/batch flow for a host with verifiable native approval.
  // No generic approval endpoint is exposed. Owner UI fallback is unchanged.
  async createApprovedInChat(input:Draft|Draft[],native:NativeCreateHost):Promise<ChatResult>{
    const plan=Array.isArray(input)?prepareBatch(input):prepareCreate(input);
    const i=await this.host.requireOwner(),ni=await native.requireOwner();
    if(!i.owner||!i.account||i.owner!==ni.owner||i.account!==ni.account||!await this.host.writesEnabled()||!await native.writesEnabled())throw Error('Write authorization unavailable');
    if(!await native.consumeNativeCreateApproval(plan,i))throw Error('Trusted native approval unavailable; use the existing owner review');
    const expected=await planDigest(plan);
    const {wrapped,actual}=trackedProvider(this.provider);
    let bound:Review|undefined;
    // Only this request can authorize the one exact persisted review, derived
    // from an already consumed, independently verified native authorization.
    const scoped:Host={
      requireOwner:()=>this.host.requireOwner(),
      writesEnabled:async()=>await this.host.writesEnabled()&&await native.writesEnabled(),
      verifyOwnerReview:async(r,identity)=>!!bound&&r.id===bound.id&&r.digest===bound.digest&&r.expires===bound.expires&&Date.now()<r.expires&&identity.owner===i.owner&&identity.account===i.account&&await planDigest(r.plan)===expected
    };
    const a=new SiteExecutionAdapter(this.db,wrapped,scoped);
    // The original v12 validator rejects non-bookkeeping fields and future dates.
    const staged=Array.isArray(input)?await a.previewBatch(input):await a.previewCreate(input);
    bound=await a.review(staged.id);
    if(await planDigest(bound.plan)!==expected)throw Error('Plan changed');
    return result(await a.approveAndExecute(staged.id),actual);
  }
}

// Optional human-readable fallback view; never renders notes, source references,
// raw payloads, or untrusted HTML. The host retains its existing form/CSRF handler.
export function renderReviewSummary(plan:Plan,names:Readonly<Record<string,string>>={}):string{
  const esc=(x:unknown)=>String(x).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  const label=(id:string)=>Object.hasOwn(names,id)&&typeof names[id]==='string'?names[id]:'Participant '+id;
  const entry=(d:Pick<Draft,'description'|'amount'|'currency'|'date'|'groupId'|'shares'>,heading:string)=>{
    const rows=d.shares.map(s=>'<tr><td>'+esc(label(s.userId))+'</td><td>'+esc(s.paid)+'</td><td>'+esc(s.owed)+'</td></tr>').join('');
    return '<section><h3>'+esc(heading)+'</h3><p><strong>'+esc(d.description)+'</strong> — '+esc(d.currency)+' '+esc(d.amount)+'</p><p>'+esc(d.date)+' · '+esc(d.groupId==='0'?'No group':(Object.hasOwn(names,'group:'+d.groupId)?names['group:'+d.groupId]:'Group '+d.groupId))+'</p><table><thead><tr><th scope="col">Participant</th><th scope="col">Paid</th><th scope="col">Share</th></tr></thead><tbody>'+rows+'</tbody></table></section>';
  };
  const recurrence=(d:{repeatInterval?:string})=>d.repeatInterval===undefined?'':'<p>Splitwise automatic recurrence: '+esc(d.repeatInterval)+'</p>';
  const draftMetadata=(d:Draft)=>recurrence(d)+(d.categoryId===undefined?'':'<p>Category ID: '+esc(d.categoryId)+'</p>')+(d.notes?'<pre>'+esc(d.notes)+'</pre>':'');
  if(plan.kind==='create')return entry(plan.draft,'Add expense')+draftMetadata(plan.draft);
  if(plan.kind==='batch')return plan.drafts.map((d,i)=>entry(d,'Add expense '+(i+1))+draftMetadata(d)).join('');
  if(plan.kind==='comment')return entry(plan.before,'Add comment to expense '+plan.before.id)+'<p>'+esc(plan.content)+'</p>';
  if(plan.kind==='delete_comment')return entry(plan.before,'Delete own comment '+plan.comment.id+' from expense '+plan.before.id)+'<p>'+esc(plan.comment.content)+'</p>';
  if(plan.kind==='attach_receipt')return entry(plan.before,(plan.previousSha256?'Replace':'Attach')+' receipt on expense '+plan.before.id)+'<p>'+esc(plan.image.filename)+' — '+esc(plan.image.size)+' bytes; SHA-256 '+esc(plan.image.sha256)+'; previous SHA-256 '+esc(plan.previousSha256??'none')+'</p>';
  const metadata=(s:typeof plan.before)=>s.notes===undefined?'':'<p>Category ID: '+esc(s.categoryId??'unavailable')+'</p><pre>'+esc(s.notes)+'</pre>';
  return entry(plan.before,'Before — '+(plan.before.deleted?'deleted':'active'))+metadata(plan.before)+recurrence(plan.before)+entry(plan.after,'After — '+(plan.after.deleted?'deleted':'active'))+metadata(plan.after)+recurrence(plan.after);
}
