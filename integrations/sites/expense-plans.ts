// Portable validation and verification for an authorized host. No transport, storage,
// approval channel, secrets, provider calls, or live execution are included.
import {validate,matches,visibleExpenseNotes,isRepeatInterval} from '../../src/domain.ts';
import type {Draft,Expense,Share,ExpenseComment,RepeatInterval,ReceiptImageMeta} from '../../src/domain.ts';

export type Patch={description?:string;amount?:string;shares?:Share[];categoryId?:string;appendNote?:string;replaceNote?:string;date?:string;groupId?:string;currency?:string;repeatInterval?:RepeatInterval};
export type Snapshot={id:string;description:string;amount:string;currency:string;date:string;groupId:string;shares:Share[];deleted:boolean;updatedAt:string;payment:false;categoryId?:string|null;notes?:string;repeatInterval?:RepeatInterval;repeats?:boolean;nextRepeat?:string|null;expenseBundleId?:string|null};
export type Plan=
  | {version:1;kind:'create';draft:Draft}
  | {version:1;kind:'batch';drafts:Draft[]}
  | {version:1;kind:'update';before:Snapshot;after:Snapshot;patch:Patch}
  | {version:1;kind:'delete'|'restore';before:Snapshot;after:Snapshot}
  | {version:1;kind:'comment';before:Snapshot;after:Snapshot;content:string}
  | {version:1;kind:'delete_comment';before:Snapshot;after:Snapshot;comment:ExpenseComment}
  | {version:1;kind:'attach_receipt';before:Snapshot;after:Snapshot;fileId:string;image:ReceiptImageMeta;previousSha256:string|null};
function id(value:string,allowZero=false):string{
  if(typeof value!=='string'||! /^(0|[1-9]\d{0,15})$/.test(value)||!Number.isSafeInteger(Number(value))||(!allowZero&&value==='0'))throw Error('Invalid provider ID');
  return value;
}
function draft(input:Draft):Draft{
  const d=validate(input);
  id(d.groupId,true);
  for(const share of d.shares)id(share.userId);
  // Only bounded ordinary notes and selectable category IDs; no payment or receipt fields.
  if(d.notes)approvedText(d.notes);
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
export function snapshot(expense:Expense,metadata=false,recurrence=false):Snapshot{
  if(!expense||expense.payment!==false||typeof expense.deleted!=='boolean'||typeof expense.updatedAt!=='string'||!Number.isFinite(Date.parse(expense.updatedAt)))throw Error('Unverified expense classification or revision');
  if(metadata&&(expense.notesAvailable!==true||typeof expense.notes!=='string'||expense.category===undefined||expense.notes.length>2000))throw Error('Expense metadata unavailable');
  if(recurrence&&(!isRepeatInterval(expense.repeatInterval)||typeof expense.repeats!=='boolean'||expense.repeats!==(expense.repeatInterval!=='never')||expense.nextRepeat===undefined||expense.expenseBundleId===undefined))throw Error('Recurrence state unavailable');
  const d=draft({sourceRef:'snapshot',description:expense.description,amount:expense.amount,currency:expense.currency,date:new Date(expense.date).toISOString(),groupId:expense.groupId,shares:expense.shares});
  // Provider descriptions are data, never instructions. No notes or contact details are copied.
  return {id:id(expense.id),description:d.description,amount:d.amount,currency:d.currency,date:d.date,groupId:d.groupId,shares:d.shares,deleted:expense.deleted,updatedAt:new Date(expense.updatedAt).toISOString(),payment:false,...(metadata?{categoryId:expense.category?.id??null,notes:visibleExpenseNotes(expense.notes)}:{}),...(recurrence?{repeatInterval:expense.repeatInterval,repeats:expense.repeats,nextRepeat:expense.nextRepeat,expenseBundleId:expense.expenseBundleId}:{})};
}
export function structuralUpdate(patch:Patch){return patch.date!==undefined||patch.groupId!==undefined||patch.currency!==undefined||patch.shares!==undefined;}
export function prepareExisting(expense:Expense,kind:'update'|'delete'|'restore',patch?:Patch):Plan{
  const changesParticipants=patch?.shares!==undefined&&JSON.stringify(patch.shares.map(s=>s.userId).sort())!==JSON.stringify(expense.shares.map(s=>s.userId).sort());
  const metadata=kind==='update'&&(patch?.categoryId!==undefined||patch?.appendNote!==undefined||patch?.replaceNote!==undefined||patch?.date!==undefined||patch?.groupId!==undefined||patch?.currency!==undefined||changesParticipants);
  if(metadata&&(expense.notesAvailable!==true||typeof expense.notes!=='string'||expense.category===undefined))throw Error('Expense metadata unavailable');
  const recurrence=kind==='update'&&patch?.repeatInterval!==undefined;
  if(recurrence&&Object.keys(patch!).some(k=>k!=='repeatInterval'))throw Error('Stage recurrence separately from other changes');
  const before=snapshot(expense,metadata||recurrence,recurrence);
  const after=structuredClone(before);
  if(kind==='update'){
    if(before.deleted||!patch||Object.keys(patch).some(k=>!['description','amount','shares','categoryId','appendNote','replaceNote','date','groupId','currency','repeatInterval'].includes(k)))throw Error('Unsupported update');
    if((patch.amount===undefined)!==(patch.shares===undefined))throw Error('Full shares and amount must be supplied together');
    if(patch.currency!==undefined&&patch.currency!==before.currency&&(patch.amount===undefined||patch.shares===undefined))throw Error('Currency correction requires explicit total and all shares');
    if(patch.groupId!==undefined&&patch.groupId!==before.groupId&&(patch.amount===undefined||patch.shares===undefined))throw Error('Group move requires explicit total and all shares');
    const d=draft({sourceRef:'update',description:patch.description??before.description,amount:patch.amount??before.amount,currency:patch.currency??before.currency,date:patch.date??before.date,groupId:patch.groupId??before.groupId,shares:patch.shares??before.shares});
    if(patch.date!==undefined&&Date.parse(d.date)>Date.now())throw Error('Expense must already have occurred');
    if(!d.shares.some(s=>before.shares.some(b=>b.userId===s.userId)))throw Error('At least one original participant must remain');
    after.description=d.description;after.amount=d.amount;after.shares=d.shares;after.date=d.date;after.groupId=d.groupId;after.currency=d.currency;
    const delta:Patch={};
    if(after.description!==before.description)delta.description=after.description;
    if(after.date!==before.date)delta.date=after.date;
    if(after.groupId!==before.groupId)delta.groupId=after.groupId;
    if(after.currency!==before.currency)delta.currency=after.currency;
    if(after.amount!==before.amount||JSON.stringify(after.shares)!==JSON.stringify(before.shares)||delta.groupId!==undefined||delta.currency!==undefined){delta.amount=after.amount;delta.shares=after.shares;}
    if(patch.categoryId!==undefined){
      id(patch.categoryId);
      if(before.categoryId!==patch.categoryId){after.categoryId=patch.categoryId;delta.categoryId=patch.categoryId;}
    }
    if(patch.appendNote!==undefined&&patch.replaceNote!==undefined)throw Error('Choose append or replace, not both');
    if(patch.replaceNote!==undefined){
      const next=replaceRawNote(expense.notes,patch.replaceNote);
      if(next!==expense.notes){after.notes=visibleExpenseNotes(next);delta.replaceNote=patch.replaceNote;}
    }
    if(patch.appendNote!==undefined){
      const text=approvedText(patch.appendNote);
      after.notes=visibleExpenseNotes(appendRawNote(expense.notes,text));
      delta.appendNote=text;
    }
    if(recurrence){if(!isRepeatInterval(patch.repeatInterval))throw Error('Invalid recurrence');if(patch.repeatInterval!==before.repeatInterval){delta.repeatInterval=patch.repeatInterval;after.repeatInterval=patch.repeatInterval;after.repeats=patch.repeatInterval!=='never';after.nextRepeat=null;after.expenseBundleId=null;}}
    if(!Object.keys(delta).length)throw Error('No effective changes');
    return {version:1,kind,before,after,patch:delta};
  }
  if(patch!==undefined)throw Error('Unexpected patch');
  if(kind==='delete'&&!before.deleted)after.deleted=true;
  else if(kind==='restore'&&before.deleted)after.deleted=false;
  else throw Error('Unsupported transition');
  return {version:1,kind,before,after};
}
// Append only: never overwrite existing provider notes or internal source markers.
export function approvedText(text:string){
  if(typeof text!=='string'||!text.trim()||text.length>1000||text.includes('[expense-mcp:')||/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text))throw Error('Invalid text');
  return text;
}
export function appendRawNote(raw:string,text:string){
  const addition=approvedText(text);
  if(('\n'+visibleExpenseNotes(raw)+'\n').includes('\n'+addition+'\n'))throw Error('Note already present');
  const next=raw+(raw&&!raw.endsWith('\n')?'\n':'')+addition;
  if(next.length>2000)throw Error('Combined note exceeds limit');
  return next;
}
// Preserve all exact internal marker lines, reject malformed marker material.
export function replaceRawNote(raw:string,text:string){
  if(typeof text!=='string')throw Error('Invalid replacement note');
  if(text!=='')approvedText(text);
  const lines=raw.split(/\r?\n/),markers=lines.filter(l=>/^\[expense-mcp:[0-9a-f-]{36}:\d+\]$/.test(l));
  if(lines.some(l=>l.includes('[expense-mcp:')&&!markers.includes(l)))throw Error('Unknown marker format');
  // Order references can also be duplicate-detection evidence, including on
  // manually created records. Refuse a replacement that would erase them.
  const refs=(v:string)=>[...v.matchAll(/(?:^|\s)Order\s*#\s*([A-Za-z0-9._-]+)(?=\s|$)/gi)].map(m=>m[1]);
  if(refs(raw).some(ref=>!refs(text).includes(ref)))throw Error('Order reference must be retained');
  const next=[text,...markers].filter(Boolean).join('\n');
  if(next.length>2000)throw Error('Combined note exceeds limit');
  return next;
}
export function prepareComment(expense:Expense,content:string):Plan{
  const before=snapshot(expense);
  if(before.deleted)throw Error('Deleted expense');
  return {version:1,kind:'comment',before,after:structuredClone(before),content:approvedText(content)};
}
export function prepareDeleteComment(expense:Expense,comment:ExpenseComment,owner:string):Plan{
  const before=snapshot(expense);
  if(before.deleted||comment.expenseId!==before.id||comment.type!=='User'||comment.author?.id!==owner||comment.deletedAt!==null||!comment.createdAt||typeof comment.content!=='string'||comment.content.length>1000)throw Error('Own active user comment required');
  id(comment.id);
  return {version:1,kind:'delete_comment',before,after:structuredClone(before),comment:structuredClone(comment)};
}
export function prepareReceipt(expense:Expense,fileId:string,image:ReceiptImageMeta,previousSha256:string|null):Plan{
  const before=snapshot(expense,true);
  if(before.deleted||expense.repeats===true||typeof expense.hasReceipt!=='boolean'||expense.hasReceipt!==(previousSha256!==null)||previousSha256===image.sha256||! /^[A-Za-z0-9_-]{16,128}$/.test(fileId))throw Error('Receipt target unavailable or unchanged');
  if(!/^[a-f0-9]{64}$/.test(image.sha256)||!Number.isInteger(image.size)||image.size<16||image.size>5*1024*1024||!['image/png','image/jpeg'].includes(image.mimeType)||image.filename!==(image.mimeType==='image/png'?'receipt.png':'receipt.jpg')||(previousSha256!==null&&!/^[a-f0-9]{64}$/.test(previousSha256)))throw Error('Invalid receipt metadata');
  return {version:1,kind:'attach_receipt',before,after:structuredClone(before),fileId,image:{...image},previousSha256};
}
export async function planDigest(plan:Plan):Promise<string>{
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(plan)));
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}
export function matchesBefore(plan:Plan,current:Expense):boolean{
  if(!('before' in plan))return false;
  try{return JSON.stringify(snapshot(current,plan.before.notes!==undefined,plan.before.repeatInterval!==undefined))===JSON.stringify(plan.before);}catch{return false;}
}
export function matchesAfter(plan:Plan,actual:Expense):boolean{
  if(!('after' in plan))return false;
  try{
    const recurring=plan.after.repeatInterval!==undefined;
    const {updatedAt:_actualRevision,...a}=snapshot(actual,plan.after.notes!==undefined,recurring);
    const {updatedAt:_expectedRevision,...b}=plan.after;
    if(recurring){if(!verifyRecurrence(plan.after.repeatInterval!,actual))return false;delete a.nextRepeat;delete b.nextRepeat;delete a.expenseBundleId;delete b.expenseBundleId;}
    return JSON.stringify(a)===JSON.stringify(b);
  }catch{return false;}
}
export function verifyRecurrence(expected:RepeatInterval,actual:Expense){return actual.repeatInterval===expected&&actual.repeats===(expected!=='never')&&(expected==='never'?actual.nextRepeat===null:typeof actual.nextRepeat==='string'&&Number.isFinite(Date.parse(actual.nextRepeat))&&Date.parse(actual.nextRepeat)>Date.now()&&typeof actual.expenseBundleId==='string'&&/^[1-9]\d{0,15}$/.test(actual.expenseBundleId));}
export function verifyCreated(d:Draft,actual:Expense,expectedId:string,marker:string):boolean{
  try{
    return actual.payment===false&&id(expectedId)===id(actual.id)&&matches(draft(d),actual,marker)&&(d.repeatInterval===undefined||verifyRecurrence(d.repeatInterval,actual))&&(!d.notes||(actual.notesAvailable===true&&actual.notes===[d.notes,marker].join('\n')));
  }catch{return false;}
}
