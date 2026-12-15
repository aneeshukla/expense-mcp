import type { Draft, Expense, ExpenseProvider, Share, ExpenseActor, RepeatInterval, ReceiptImage } from '../domain.ts';
import {isRepeatInterval} from '../domain.ts';
import type { LoadedReceipt } from '../local-receipt.ts';
const BASE='https://secure.splitwise.com/api/v3.0/';
type Obj=Record<string,any>;
function numericId(s:string,allowZero=false):number {if(!/^\d+$/.test(s)||!Number.isSafeInteger(Number(s))||Number(s)<(allowZero?0:1))throw new Error('Invalid Splitwise ID');return Number(s);}
// Copy only ID and display name; never expose raw user objects or contact data.
function auditActor(raw:unknown):ExpenseActor|null{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
  const u=raw as Record<string,unknown>;
  const id=typeof u.id==='string'||typeof u.id==='number'?String(u.id):'';
  if(!/^[1-9]\d{0,15}$/.test(id)||!Number.isSafeInteger(Number(id)))return null;
  const name=[u.first_name,u.last_name].filter((v):v is string=>typeof v==='string').map(v=>v.trim()).filter(Boolean).join(' ').slice(0,200);
  return {id,...(name?{name}:{})};
}
function auditTime(raw:unknown):string|null{
  if(typeof raw!=='string'||!/^\d{4}-\d{2}-\d{2}T/.test(raw)||!Number.isFinite(Date.parse(raw)))return null;
  return new Date(raw).toISOString();
}
function readId(raw:unknown):string{
  const value=typeof raw==='string'||typeof raw==='number'?String(raw):'';
  if(!/^(0|[1-9]\d{0,15})$/.test(value)||!Number.isSafeInteger(Number(value)))throw Error('Invalid provider ID');
  return value;
}
function boundedText(raw:unknown,max:number):string{
  if(typeof raw!=='string')throw Error('Invalid provider text');
  return raw.slice(0,max);
}
function balances(raw:unknown){
  if(raw==null)return null;
  if(!Array.isArray(raw)||raw.length>200)throw Error('Invalid balance response');
  const seen=new Set<string>();
  return raw.map(b=>{
    if(!b||typeof b.currency_code!=='string'||!/^[A-Z]{3}$/.test(b.currency_code)||seen.has(b.currency_code)||typeof b.amount!=='string'||! /^-?\d{1,16}(\.\d{1,2})?$/.test(b.amount))throw Error('Invalid balance');
    seen.add(b.currency_code);return {currency:b.currency_code,amount:b.amount};
  });
}
function debtRows(raw:unknown){
  if(raw==null)return null;
  if(!Array.isArray(raw)||raw.length>2000)throw Error('Invalid debts');
  return raw.map(d=>{
    const b=balances([{currency_code:d.currency_code,amount:d.amount}])![0];
    if(b.amount.startsWith('-'))throw Error('Invalid debt');
    return {from:readId(d.from),to:readId(d.to),...b};
  });
}
function category(raw:unknown){
  if(raw==null)return null;
  if(typeof raw!=='object'||Array.isArray(raw))throw Error('Invalid category');
  const v=raw as Obj;return {id:readId(v.id),name:boundedText(v.name,200)};
}
function commentRow(v:Obj,expenseId:string){
  if(!v||readId(v.relation_id)!==expenseId||v.relation_type!=='ExpenseComment')throw Error('Unexpected comment target');
  if(v.deleted_at!=null&&!auditTime(v.deleted_at))throw Error('Invalid comment deletion timestamp');
  return {id:readId(v.id),expenseId,type:boundedText(v.comment_type,40),content:boundedText(v.content,4000),createdAt:auditTime(v.created_at),deletedAt:auditTime(v.deleted_at),author:auditActor(v.user)};
}
function normalizeRepayments(raw:unknown){
  if(raw==null)return null;
  if(!Array.isArray(raw)||raw.length>100)throw Error('Invalid repayments');
  return raw.map(r=>{if(!r||typeof r.amount!=='string'||!/^\d{1,12}(\.\d{1,2})?$/.test(r.amount))throw Error('Invalid repayment');const from=readId(r.from),to=readId(r.to);if(from==='0'||to==='0'||from===to)throw Error('Invalid repayment parties');return {from,to,amount:r.amount};});
}
function normalize(e:Obj):Expense {if(!e||e.id==null||!Array.isArray(e.users))throw new Error('Unexpected Splitwise expense response');return {id:String(e.id),description:String(e.description),amount:String(e.cost),currency:String(e.currency_code),date:String(e.date),groupId:String(e.group_id??0),notes:String(e.details??''),notesAvailable:e.details===null||typeof e.details==='string',repeatInterval:isRepeatInterval(e.repeat_interval)?e.repeat_interval:undefined,repeats:typeof e.repeats==='boolean'?e.repeats:undefined,nextRepeat:e.next_repeat===null?null:auditTime(e.next_repeat)??undefined,expenseBundleId:e.expense_bundle_id==null?null:readId(e.expense_bundle_id),deleted:!!e.deleted_at,deletedAt:auditTime(e.deleted_at),deletedBy:auditActor(e.deleted_by),category:e.category===undefined?undefined:category(e.category),createdBy:auditActor(e.created_by),createdAt:auditTime(e.created_at),updatedBy:auditActor(e.updated_by),updatedAt:typeof e.updated_at==='string'?e.updated_at:undefined,payment:typeof e.payment==='boolean'?e.payment:undefined,transactionConfirmed:typeof e.transaction_confirmed==='boolean'?e.transaction_confirmed:undefined,repayments:e.payment===true?normalizeRepayments(e.repayments):undefined,hasReceipt:e.receipt===null?false:e.receipt&&typeof e.receipt==='object'&&'original' in e.receipt?(e.receipt.original===null?false:typeof e.receipt.original==='string'?!!e.receipt.original:undefined):undefined,shares:e.users.map((u:Obj)=>({userId:String(u.user_id??u.user?.id),paid:String(u.paid_share),owed:String(u.owed_share)}))};}
export class SplitwiseProvider implements ExpenseProvider {
  readonly id='splitwise'; private key:string;private request:typeof fetch;
  constructor(key:string,request:typeof fetch=fetch){if(!key)throw new Error('Set SPLITWISE_API_KEY securely');this.key=key;this.request=request;}
  capabilities(){return ['list_groups','list_friends','list_expenses','get_expense','search_expenses','check_duplicates','sync_expenses','list_cached_expenses','preview_expense','local_approved_create','reconcile','preview_update','preview_delete','preview_restore','preview_batch','get_batch_status','find_recovery_candidates','local_receipt_attach'];}
  private async call(path:string,query?:Record<string,string>,body?:Obj|FormData):Promise<Obj>{
    const url=new URL(path,BASE);if(query)url.search=new URLSearchParams(query).toString();
    const res=await this.request(url,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${this.key}`,Accept:'application/json',...(body&&!(body instanceof FormData)?{'Content-Type':'application/json'}:{})},body:body instanceof FormData?body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!res.ok)throw new Error(`Splitwise HTTP ${res.status}`);
    const reader=res.body?.getReader();if(!reader)throw new Error('Empty response');let size=0;const chunks:Uint8Array[]=[];while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>16*1024*1024){await reader.cancel();throw new Error('Response exceeds limit');}chunks.push(value);}const bytes=new Uint8Array(size);let pos=0;for(const chunk of chunks){bytes.set(chunk,pos);pos+=chunk.length;}const data=JSON.parse(new TextDecoder().decode(bytes));
    if(!data||typeof data!=='object'||data.success===false||(data.errors&&Object.keys(data.errors).length))throw new Error('Splitwise rejected request');return data;
  }
  async accountId(){const x=await this.call('get_current_user');if(x.user?.id==null)throw new Error('Missing account ID');return String(x.user.id);}
  async listGroups(){const x=await this.call('get_groups');if(!Array.isArray(x.groups))throw new Error('Unexpected response');return x.groups.map((g:Obj)=>({id:String(g.id),name:g.name,members:g.members?.map((u:Obj)=>({id:String(u.id),name:[u.first_name,u.last_name].filter(Boolean).join(' ')}))}));}
  async listFriends(){const x=await this.call('get_friends');if(!Array.isArray(x.friends))throw new Error('Unexpected response');return x.friends.map((u:Obj)=>({id:String(u.id),name:[u.first_name,u.last_name].filter(Boolean).join(' ')}));}
  async friendBalances(friendId?:string){
    const x=friendId?await this.call('get_friend/'+numericId(friendId)):await this.call('get_friends');
    const rows=friendId?[x.friend]:x.friends;
    if(!Array.isArray(rows)||rows.length>5000)throw Error('Invalid friend response');
    return rows.map(f=>{
      const actor=auditActor(f);if(!actor||(friendId&&actor.id!==friendId))throw Error('Invalid friend identity');
      if(f.groups!=null&&(!Array.isArray(f.groups)||f.groups.length>500))throw Error('Invalid friend groups');
      return {...actor,balances:balances(f.balance),groups:f.groups==null?null:f.groups.map((g:Obj)=>({groupId:readId(g.group_id),balances:balances(g.balance)})),updatedAt:auditTime(f.updated_at)};
    });
  }
  async groupBalances(groupId:string){
    const x=await this.call('get_group/'+numericId(groupId)),g=x.group;
    if(!g||readId(g.id)!==groupId||!Array.isArray(g.members)||g.members.length>500)throw Error('Invalid group response');
    return {id:groupId,name:boundedText(g.name,255),simplifyByDefault:typeof g.simplify_by_default==='boolean'?g.simplify_by_default:null,members:g.members.map((m:Obj)=>{
      const actor=auditActor(m);if(!actor)throw Error('Invalid member identity');return {...actor,balances:balances(m.balance)};
    }),originalDebts:debtRows(g.original_debts),simplifiedDebts:debtRows(g.simplified_debts),updatedAt:auditTime(g.updated_at)};
  }
  async recentActivity(updatedAfter:string,limit:number){
    if(!auditTime(updatedAfter)||!Number.isInteger(limit)||limit<1||limit>100)throw Error('Invalid activity bounds');
    const x=await this.call('get_notifications',{updated_after:updatedAfter,limit:String(limit)});
    if(!Array.isArray(x.notifications)||x.notifications.length>limit)throw Error('Invalid notification response');
    const types=['expense_added','expense_updated','expense_deleted','comment_added','added_to_group','removed_from_group','group_deleted','group_settings_changed','friend_added','friend_removed','news','debt_simplification','group_restored','expense_restored','group_currency_conversion','friend_currency_conversion'];
    return {items:x.notifications.map((n:Obj)=>{
      if(!Number.isInteger(n.type)||n.type<0)throw Error('Invalid notification type');
      const when=auditTime(n.created_at);if(!when)throw Error('Invalid notification date');
      // Only plain text, never render provider HTML, URLs, images or instructions.
      const content=boundedText(n.content,4000).replace(/<br\s*\/?\s*>/gi,'\n').replace(/<[^>]*>/g,'').replace(/[<>]/g,'');
      return {id:readId(n.id),type:n.type,event:types[n.type]??'unknown',createdAt:when,actorId:n.created_by==null?null:readId(n.created_by),source:n.source&&typeof n.source.type==='string'&&n.source.id!=null?{type:boundedText(n.source.type,40),id:readId(n.source.id)}:null,content};
    }),limit,possiblyTruncated:x.notifications.length===limit,complete:false};
  }
  async listCategories(){
    const x=await this.call('get_categories');
    if(!Array.isArray(x.categories)||x.categories.length>200)throw Error('Invalid categories');
    return x.categories.map((p:Obj)=>{
      if(!Array.isArray(p.subcategories)||p.subcategories.length>200)throw Error('Invalid subcategories');
      return {...category(p)!,subcategories:p.subcategories.map(category)};
    });
  }
  async expenseComments(expenseId:string){
    const x=await this.call('get_comments',{expense_id:String(numericId(expenseId))});
    if(!Array.isArray(x.comments)||x.comments.length>2000)throw Error('Invalid comments');
    return x.comments.map((v:Obj)=>commentRow(v,expenseId));
  }
  async listExpenses(q:{friendId?:string;groupId?:string;limit?:number;offset?:number;datedAfter?:string;datedBefore?:string;updatedAfter?:string;updatedBefore?:string}){const limit=q.limit??20,offset=q.offset??0;if(!Number.isInteger(limit)||limit<1||limit>100||!Number.isInteger(offset)||offset<0)throw new Error('Invalid page');const query:Record<string,string>={limit:String(limit),offset:String(offset)};if(q.groupId!==undefined&&q.groupId!=='0')query.group_id=String(numericId(q.groupId,true));if(q.friendId!==undefined&&q.groupId===undefined)query.friend_id=String(numericId(q.friendId));if(q.datedAfter!==undefined)query.dated_after=q.datedAfter;if(q.datedBefore!==undefined)query.dated_before=q.datedBefore;if(q.updatedAfter!==undefined)query.updated_after=q.updatedAfter;if(q.updatedBefore!==undefined)query.updated_before=q.updatedBefore;const x=await this.call('get_expenses',query);if(!Array.isArray(x.expenses))throw new Error('Unexpected response');return x.expenses.map(normalize);}
  // Internal server-only metadata; never expose storage URLs through normal reads.
  async getReceiptResource(id:string){const x=await this.call('get_expense/'+numericId(id));const expense=normalize(x.expense);const original=x.expense.receipt?.original;return {expense,original:typeof original==='string'&&original?original:null};}
  async getExpense(id:string){const x=await this.call(`get_expense/${numericId(id)}`);return normalize(x.expense);}
  async createExpense(d:Draft,marker:string){const body:Obj={cost:d.amount,description:d.description,details:[d.notes,marker].filter(Boolean).join('\n'),date:d.date,currency_code:d.currency,group_id:numericId(d.groupId,true),...(d.categoryId!==undefined?{category_id:numericId(d.categoryId)}:{}),...(d.repeatInterval!==undefined?{repeat_interval:d.repeatInterval}:{})};d.shares.forEach((s,i)=>{body[`users__${i}__user_id`]=numericId(s.userId);body[`users__${i}__paid_share`]=s.paid;body[`users__${i}__owed_share`]=s.owed;});const x=await this.call('create_expense',undefined,body);if(!Array.isArray(x.expenses)||x.expenses.length!==1||x.expenses[0].id==null)throw new Error('Missing unique created expense ID');return String(x.expenses[0].id);}
  async listCurrencies(){
    const x=await this.call('get_currencies');
    if(!Array.isArray(x.currencies)||x.currencies.length>500)throw Error('Invalid currencies');
    return x.currencies.map((v:Obj)=>{if(typeof v.currency_code!=='string'||! /^[A-Z]{3}$/.test(v.currency_code))throw Error('Invalid currency');return v.currency_code;});
  }
  async updateExpense(id:string,patch:{description?:string;amount?:string;shares?:Share[];categoryId?:string;notes?:string;date?:string;groupId?:string;currency?:string;repeatInterval?:RepeatInterval}){
    const body:Obj={};
    if(patch.description!==undefined)body.description=patch.description;
    if(patch.date!==undefined)body.date=patch.date;
    if(patch.groupId!==undefined)body.group_id=numericId(patch.groupId,true);
    if(patch.currency!==undefined)body.currency_code=patch.currency;
    if(patch.repeatInterval!==undefined){if(!isRepeatInterval(patch.repeatInterval))throw Error('Invalid recurrence');body.repeat_interval=patch.repeatInterval;}
    if(patch.categoryId!==undefined)body.category_id=numericId(patch.categoryId);
    if(patch.notes!==undefined){if(typeof patch.notes!=='string'||patch.notes.length>2000)throw Error('Invalid notes');body.details=patch.notes;}
    if((patch.amount===undefined)!==(patch.shares===undefined))throw Error('Amount and shares required together');
    if(patch.amount!==undefined&&patch.shares!==undefined){body.cost=patch.amount;patch.shares.forEach((s,i)=>{body[`users__${i}__user_id`]=numericId(s.userId);body[`users__${i}__paid_share`]=s.paid;body[`users__${i}__owed_share`]=s.owed;});}
    if(!Object.keys(body).length)throw Error('Empty patch');
    const x=await this.call(`update_expense/${numericId(id)}`,undefined,body);
    if(!Array.isArray(x.expenses)||x.expenses.length!==1||String(x.expenses[0].id)!==id)throw Error('Missing updated expense ID');
  }
  async createComment(expenseId:string,content:string){
    if(typeof content!=='string'||!content.trim()||content.length>1000)throw Error('Invalid comment');
    const x=await this.call('create_comment',undefined,{expense_id:numericId(expenseId),content});
    const c=commentRow(x.comment,expenseId);
    if(c.type!=='User'||c.content!==content||c.deletedAt!==null||!c.author||!c.createdAt)throw Error('Unexpected comment result');
    return c.id;
  }
  async deleteComment(expenseId:string,commentId:string){
    const x=await this.call('delete_comment/'+numericId(commentId),undefined,{});
    const row=commentRow(x.comment,expenseId);
    if(row.id!==commentId||row.deletedAt===null)throw Error('Comment deletion not confirmed');
  }
  async deleteExpense(id:string){const x=await this.call(`delete_expense/${numericId(id)}`,undefined,{});if(x.success!==true)throw Error('Deletion not confirmed');}
  async restoreExpense(id:string){const x=await this.call(`undelete_expense/${numericId(id)}`,undefined,{});if(x.success!==true)throw Error('Restoration not confirmed');}
  async attachReceiptImage(id:string,image:ReceiptImage){
    const form=new FormData();form.append('receipt',new Blob([new Uint8Array(image.bytes)],{type:image.meta.mimeType}),image.meta.filename);
    const x=await this.call('update_expense/'+numericId(id),undefined,form);
    if(!Array.isArray(x.expenses)||x.expenses.length!==1||String(x.expenses[0].id)!==id||typeof x.expenses[0].receipt?.original!=='string'||!x.expenses[0].receipt.original)throw Error('Provider did not confirm attachment');
  }
  async attachReceipt(id:string,receipt:LoadedReceipt){
    const form=new FormData();
    form.append('receipt',new Blob([new Uint8Array(receipt.bytes)],{type:receipt.meta.mimeType}),receipt.meta.filename);
    const x=await this.call(`update_expense/${numericId(id)}`,undefined,form);
    if(!Array.isArray(x.expenses)||x.expenses.length!==1||String(x.expenses[0].id)!==id||typeof x.expenses[0].receipt?.original!=='string'||!x.expenses[0].receipt.original)throw Error('Provider did not confirm attachment');
  }
}
