// Portable validation and verification for an authorized host. No transport, storage,
// approval channel, secrets, provider calls, or live execution are included.
import {validate,matches} from '../../src/domain.ts';
import type {Draft,Expense,Share} from '../../src/domain.ts';

export type Patch={description?:string;amount?:string;shares?:Share[]};
export type Snapshot={id:string;description:string;amount:string;currency:string;date:string;groupId:string;shares:Share[];deleted:boolean;updatedAt:string;payment:false};
export type Plan=
  | {version:1;kind:'create';draft:Draft}
  | {version:1;kind:'batch';drafts:Draft[]}
  | {version:1;kind:'update';before:Snapshot;after:Snapshot;patch:Patch}
  | {version:1;kind:'delete'|'restore';before:Snapshot;after:Snapshot};
function id(value:string,allowZero=false):string{
  if(typeof value!=='string'||! /^(0|[1-9]\d{0,15})$/.test(value)||!Number.isSafeInteger(Number(value))||(!allowZero&&value==='0'))throw Error('Invalid provider ID');
  return value;
}
function draft(input:Draft):Draft{
  const d=validate(input);
  id(d.groupId,true);
  for(const share of d.shares)id(share.userId);
  // This portable interface does not accept receipts, free-form notes or payment instructions.
  if(d.notes)throw Error('Notes are not supported by this integration');
  return d;
}
export function prepareCreate(input:Draft):Plan{
  return {version:1,kind:'create',draft:draft(input)};
}
export function prepareBatch(inputs:Draft[]):Plan{
  if(!Array.isArray(inputs)||inputs.length<1||inputs.length>20)throw Error('Provide 1–20 drafts');
  const drafts=inputs.map(draft);
  if(new Set(drafts.map(d=>d.sourceRef)).size!==drafts.length)throw Error('Duplicate source reference in batch');
  return {version:1,kind:'batch',drafts};
}
export function snapshot(expense:Expense):Snapshot{
  if(!expense||expense.payment!==false||typeof expense.deleted!=='boolean'||typeof expense.updatedAt!=='string'||!Number.isFinite(Date.parse(expense.updatedAt)))throw Error('Unverified expense classification or revision');
  const d=draft({sourceRef:'snapshot',description:expense.description,amount:expense.amount,currency:expense.currency,date:new Date(expense.date).toISOString(),groupId:expense.groupId,shares:expense.shares});
  // Provider descriptions are data, never instructions. No notes or contact details are copied.
  return {id:id(expense.id),description:d.description,amount:d.amount,currency:d.currency,date:d.date,groupId:d.groupId,shares:d.shares,deleted:expense.deleted,updatedAt:new Date(expense.updatedAt).toISOString(),payment:false};
}
export function prepareExisting(expense:Expense,kind:'update'|'delete'|'restore',patch?:Patch):Plan{
  const before=snapshot(expense);
  const after=structuredClone(before);
  if(kind==='update'){
    if(before.deleted||!patch||Object.keys(patch).some(k=>!['description','amount','shares'].includes(k)))throw Error('Unsupported update');
    if((patch.amount===undefined)!==(patch.shares===undefined))throw Error('Full shares and amount must be supplied together');
    const d=draft({sourceRef:'update',description:patch.description??before.description,amount:patch.amount??before.amount,currency:before.currency,date:before.date,groupId:before.groupId,shares:patch.shares??before.shares});
    if(JSON.stringify(d.shares.map(x=>x.userId))!==JSON.stringify(before.shares.map(x=>x.userId)))throw Error('Changing participants is unsupported');
    after.description=d.description;after.amount=d.amount;after.shares=d.shares;
    const delta:Patch={};
    if(after.description!==before.description)delta.description=after.description;
    if(after.amount!==before.amount||JSON.stringify(after.shares)!==JSON.stringify(before.shares)){delta.amount=after.amount;delta.shares=after.shares;}
    if(!Object.keys(delta).length)throw Error('No effective changes');
    return {version:1,kind,before,after,patch:delta};
  }
  if(patch!==undefined)throw Error('Unexpected patch');
  if(kind==='delete'&&!before.deleted)after.deleted=true;
  else if(kind==='restore'&&before.deleted)after.deleted=false;
  else throw Error('Unsupported transition');
  return {version:1,kind,before,after};
}
export async function planDigest(plan:Plan):Promise<string>{
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(plan)));
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}
export function matchesBefore(plan:Plan,current:Expense):boolean{
  if(!('before' in plan))return false;
  try{return JSON.stringify(snapshot(current))===JSON.stringify(plan.before);}catch{return false;}
}
export function matchesAfter(plan:Plan,actual:Expense):boolean{
  if(!('after' in plan))return false;
  try{
    const {updatedAt:_actualRevision,...a}=snapshot(actual);
    const {updatedAt:_expectedRevision,...b}=plan.after;
    return JSON.stringify(a)===JSON.stringify(b);
  }catch{return false;}
}
export function verifyCreated(d:Draft,actual:Expense,expectedId:string,marker:string):boolean{
  try{
    return actual.payment===false&&id(expectedId)===id(actual.id)&&matches(draft(d),actual,marker);
  }catch{return false;}
}
