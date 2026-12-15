// v16: server-requested user confirmation within the MCP conversation.
// The dispatcher must supply a trusted, request-bound interactive transport.
// A normal model tool argument, chat transcript, or widget assertion is NOT a response.
import {SiteExecutionAdapter} from './live-adapter.ts';
import type {Database,Host} from './live-adapter.ts';
import {ChatBookkeeping} from './chat-bookkeeping.ts';
import type {ChatResult} from './chat-bookkeeping.ts';
import type {Plan} from './expense-plans.ts';
import type {Draft,ExpenseProvider} from '../../src/domain.ts';

type Identity=Awaited<ReturnType<Host['requireOwner']>>;
type Review=Awaited<ReturnType<SiteExecutionAdapter['review']>>;
export type ConfirmationForm={
  mode:'form';message:string;
  requestedSchema:{type:'object';properties:{confirm:{type:'boolean';title:string;description:string}};required:['confirm']};
};
export interface InteractiveOwnerHost extends Host {
  // Must be established from the authenticated originating request and client
  // capabilities, NOT from a caller-supplied flag. Only interactive human sessions
  // whose client actually renders the form and returns user input are eligible.
  canElicitOwnerConfirmation(identity:Identity):Promise<boolean>;
  // Use the real MCP elicitation/input-required transport. The host must correlate
  // the response with the exact originating request, authenticated identity and
  // immutable review (id/digest/expiry). Never expose this callback as a tool.
  elicitOwnerConfirmation(form:ConfirmationForm,review:Review,identity:Identity):Promise<unknown>;
  // Resolve optional names from owner-scoped trusted provider data/cache only.
  reviewNames?(review:Review,identity:Identity):Promise<Readonly<Record<string,string>>>;
}
const same=(a:Identity,b:Identity)=>!!a.owner&&!!a.account&&a.owner===b.owner&&a.account===b.account;
// Quote untrusted display data and neutralize Unicode bidi/control formatting.
const q=(v:string)=>JSON.stringify(v.replace(/[\p{Cc}\p{Cf}]/gu,c=>'\\u'+c.codePointAt(0)!.toString(16).padStart(4,'0')).replace(/[<>&]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')));
function entry(d:Pick<Draft,'description'|'amount'|'currency'|'date'|'groupId'|'shares'>,names:Readonly<Record<string,string>>){
  const name=(id:string)=>Object.hasOwn(names,id)&&typeof names[id]==='string'?q(names[id])+' (ID '+id+')':'Participant '+id;
  const group=d.groupId==='0'?'No group':Object.hasOwn(names,'group:'+d.groupId)?q(names['group:'+d.groupId])+' (ID '+d.groupId+')':'Group '+d.groupId;
  return [q(d.description)+' — '+d.currency+' '+d.amount,'Date: '+d.date,'Group: '+group,...d.shares.map(s=>name(s.userId)+': paid '+s.paid+', share '+s.owed)].join('\n');
}
export function confirmationForm(plan:Plan,names:Readonly<Record<string,string>>={}):ConfirmationForm{
  let detail:string;
  const draftMetadata=(d:Draft)=>(d.repeatInterval===undefined?'':'\nSplitwise automatic recurrence: '+d.repeatInterval)+(d.categoryId===undefined?'':'\nCategory ID: '+d.categoryId)+(d.notes?'\nNote: '+q(d.notes):'');
  if(plan.kind==='create')detail='ADD EXPENSE\n'+entry(plan.draft,names)+draftMetadata(plan.draft);
  else if(plan.kind==='batch')detail='ADD '+plan.drafts.length+' EXPENSES\n'+plan.drafts.map((d,i)=>'Expense '+(i+1)+'\n'+entry(d,names)+draftMetadata(d)).join('\n\n');
  else if(plan.kind==='comment')detail='ADD COMMENT TO EXPENSE '+plan.before.id+'\n'+entry(plan.before,names)+'\nComment: '+q(plan.content);
  else if(plan.kind==='attach_receipt')detail=(plan.previousSha256?'REPLACE':'ATTACH')+' RECEIPT ON EXPENSE '+plan.before.id+'\n'+entry(plan.before,names)+'\nFile: '+plan.image.filename+'; '+plan.image.size+' bytes\nSHA-256: '+plan.image.sha256+'\nPrevious SHA-256: '+(plan.previousSha256??'none');
  else if(plan.kind==='delete_comment')detail='DELETE OWN COMMENT '+plan.comment.id+' FROM EXPENSE '+plan.before.id+'\n'+entry(plan.before,names)+'\nComment: '+q(plan.comment.content);
  else detail=plan.kind.toUpperCase()+' EXPENSE '+plan.before.id+'\nBefore ('+(plan.before.deleted?'deleted':'active')+'):\n'+entry(plan.before,names)+'\nAfter ('+(plan.after.deleted?'deleted':'active')+'):\n'+entry(plan.after,names);
  if(plan.kind==='update'&&plan.before.notes!==undefined)detail+='\nBefore category: '+(plan.before.categoryId??'unavailable')+'\nBefore notes: '+q(plan.before.notes)+'\nAfter category: '+(plan.after.categoryId??'unavailable')+'\nAfter notes: '+q(plan.after.notes??'');
  if(plan.kind==='update'&&plan.patch.repeatInterval!==undefined)detail+='\nBefore recurrence: '+plan.before.repeatInterval+'; next repeat: '+(plan.before.nextRepeat??'none')+'\nAfter recurrence: '+plan.after.repeatInterval+'; Splitwise controls future repeats.';
  return {mode:'form',message:'Confirm bookkeeping in Splitwise. No payment or transfer will be made.\n\n'+detail,requestedSchema:{type:'object',properties:{confirm:{type:'boolean',title:'Approve this exact expense change',description:'Confirm these are already-incurred ordinary expenses and the displayed change is correct.'}},required:['confirm']}};
}
function accepted(response:unknown):boolean{
  if(!response||typeof response!=='object')return false;
  const r=response as {action?:unknown;content?:unknown};
  return r.action==='accept'&&!!r.content&&typeof r.content==='object'&&Object.keys(r.content).length===1&&Object.hasOwn(r.content,'confirm')&&(r.content as {confirm?:unknown}).confirm===true;
}
export type InteractiveResult=ChatResult|{operationId:string;state:'approval_unavailable'|'not_approved';verified:false;message:string};
export class InChatConfirmation {
  private db:Database;private provider:ExpenseProvider;private host:InteractiveOwnerHost;
  constructor(db:Database,provider:ExpenseProvider,host:InteractiveOwnerHost){this.db=db;this.provider=provider;this.host=host;}
  async confirm(operationId:string):Promise<InteractiveResult>{
    const host=this.host,identity=await host.requireOwner();
    const adapter=new SiteExecutionAdapter(this.db,this.provider,host);
    const review=await adapter.review(operationId);
    const unavailable=():InteractiveResult=>({operationId,state:'approval_unavailable',verified:false,message:'Interactive owner confirmation is unavailable. Nothing submitted; use the existing private review.'});
    const denied=():InteractiveResult=>({operationId,state:'not_approved',verified:false,message:'Expense not approved. Nothing submitted.'});
    if(!identity.owner||!identity.account||!await host.writesEnabled())return unavailable();
    if(!await host.canElicitOwnerConfirmation(identity))return unavailable();
    let response:unknown;
    try{
      const names=await host.reviewNames?.(review,identity);
      response=await host.elicitOwnerConfirmation(confirmationForm(review.plan,names),structuredClone(review),identity);
    }catch{return unavailable();}
    if(!accepted(response))return denied();
    if(Date.now()>=review.expires||!same(identity,await host.requireOwner())||!await host.writesEnabled())return unavailable();
    let consumed=false;
    // Authorization exists only in this request after a verified interactive
    // response. The persistent CAS/account lock remains the final replay barrier.
    const scoped:Host={
      requireOwner:()=>host.requireOwner(),
      writesEnabled:()=>host.writesEnabled(),
      recurrenceEnabled:()=>host.recurrenceEnabled?.()??Promise.resolve(false),
      receiptUploadEnabled:()=>host.receiptUploadEnabled?.()??Promise.resolve(false),
      commentDeletionEnabled:()=>host.commentDeletionEnabled?.()??Promise.resolve(false),
      verifyOwnerReview:async(r,i)=>{
        if(consumed||!same(i,identity)||r.id!==review.id||r.digest!==review.digest||r.expires!==review.expires||Date.now()>=review.expires)return false;
        consumed=true;return true;
      }
    };
    return new ChatBookkeeping(this.db,this.provider,scoped).executeReviewed(review.id,review.digest);
  }
}
