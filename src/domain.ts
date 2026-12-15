export type ReceiptImageMeta={sha256:string;size:number;mimeType:'image/png'|'image/jpeg';filename:'receipt.png'|'receipt.jpg'};
export type ReceiptImage={meta:ReceiptImageMeta;bytes:Uint8Array};
export type Share = { userId: string; paid: string; owed: string };
export type RepeatInterval='never'|'weekly'|'fortnightly'|'monthly'|'yearly';
export function isRepeatInterval(v:unknown):v is RepeatInterval{return typeof v==='string'&&['never','weekly','fortnightly','monthly','yearly'].includes(v);}
export type Draft = { sourceRef: string; description: string; amount: string; currency: string; date: string; groupId: string; shares: Share[]; notes?: string; categoryId?:string; repeatInterval?:RepeatInterval };
// Optional provider-reported audit metadata, never inferred from paid shares.
export type ExpenseActor = {id:string;name?:string};
export type ExpenseCategory = {id:string;name:string};
export type ExpenseComment = {id:string;expenseId:string;type:string;content:string;createdAt:string|null;deletedAt:string|null;author:ExpenseActor|null};
export type Repayment={from:string;to:string;amount:string};
export type Expense = Omit<Draft, 'sourceRef'|'notes'|'categoryId'|'repeatInterval'> & { id: string; notes: string; deleted: boolean; category?:ExpenseCategory|null; notesAvailable?:boolean; createdBy?:ExpenseActor|null; createdAt?:string|null; updatedBy?:ExpenseActor|null; updatedAt?:string; deletedBy?:ExpenseActor|null; deletedAt?:string|null; payment?:boolean; transactionConfirmed?:boolean; repayments?:Repayment[]|null; hasReceipt?:boolean; repeatInterval?:RepeatInterval; repeats?:boolean; nextRepeat?:string|null; expenseBundleId?:string|null };
// Explicit allowlist for detailed expense reads. Missing metadata is unknown,
// not a claim that the payer or the authenticated owner created the record.
export function expenseAudit(e:Expense){
  const actor=(a:ExpenseActor|null|undefined)=>a?{id:a.id,...(a.name?{name:a.name}:{})}:null;
  return {createdBy:actor(e.createdBy),createdAt:e.createdAt??null,updatedBy:actor(e.updatedBy),updatedAt:e.updatedAt??null};
}
// Remove internal idempotency marker lines from the user-facing note. Preserve
// them in raw provider metadata for duplicate detection and reconciliation.
export function visibleExpenseNotes(notes:string){return notes.split(/\r?\n/).filter(line=>!/^\[expense-mcp:[0-9a-f-]{36}:\d+\]$/.test(line)).join('\n');}
export interface ExpenseProvider {
  readonly id: string;
  accountId(): Promise<string>;
  capabilities(): string[];
  listGroups(): Promise<unknown[]>;
  listFriends(): Promise<unknown[]>;
  listExpenses(query: {friendId?:string;groupId?:string;limit?:number;offset?:number;datedAfter?:string;datedBefore?:string;updatedAfter?:string;updatedBefore?:string}): Promise<Expense[]>;
  getExpense(id: string): Promise<Expense>;
  createExpense(draft: Draft, marker: string): Promise<string>;
  updateExpense?(id:string,patch:{description?:string;amount?:string;shares?:Share[];categoryId?:string;notes?:string;date?:string;groupId?:string;currency?:string;repeatInterval?:RepeatInterval}):Promise<void>;
  listCurrencies?():Promise<string[]>;
  listCategories?():Promise<{id:string;name:string;subcategories:(ExpenseCategory|null)[]}[]>;
  expenseComments?(id:string):Promise<ExpenseComment[]>;
  createComment?(expenseId:string,content:string):Promise<string>;
  deleteComment?(expenseId:string,commentId:string):Promise<void>;
  deleteExpense?(id:string):Promise<void>;
  restoreExpense?(id:string):Promise<void>;
  readReceiptImage?(expenseId:string,account:string):Promise<ReceiptImage|null>;
  loadReceiptInput?(expenseId:string,fileId:string,account:string):Promise<ReceiptImage>;
  attachReceiptImage?(expenseId:string,image:ReceiptImage):Promise<void>;
  attachReceipt?(id:string,receipt:import('./local-receipt.ts').LoadedReceipt):Promise<void>;
}
export function cents(s: string): bigint {
  if (typeof s !== 'string' || !/^\d{1,12}(\.\d{1,2})?$/.test(s)) throw new Error('Amount must be a non-negative decimal string, at most two decimal places');
  const [whole,frac=''] = s.split('.'); return BigInt(whole)*100n+BigInt(frac.padEnd(2,'0'));
}
export function money(n: bigint): string { return (n/100n).toString()+'.'+(n%100n).toString().padStart(2,'0'); }
// Splitwise's API accepts at most two decimals. Fail closed on unknown or
// higher-precision currencies; use runtime ICU currency metadata for supported ones.
export function currencyScale(currency:string):0|2 {
  if(typeof currency!=='string'||!Intl.supportedValuesOf('currency').includes(currency))throw Error('Unknown or unsupported currency');
  const digits=new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits;
  if(digits===0)return 0;
  if(digits===2)return 2;
  throw Error('Currency precision unsupported by this version');
}
export function currencyCents(s:string,currency:string):bigint{
  const n=cents(s);
  if(currencyScale(currency)===0&&n%100n!==0n)throw Error('Currency requires whole units');
  return n;
}
export function validate(d: Draft): Draft {
  if (!d || typeof d.sourceRef !== 'string' || !d.sourceRef.trim() || d.sourceRef.length>256) throw new Error('Stable sourceRef required (unique transaction reference, not a newly invented ID)');
  if(typeof d.description!=='string'||!d.description.trim()||d.description.length>255) throw new Error('Description required, max 255 chars');
  if(!/^[A-Z]{3}$/.test(d.currency)) throw new Error('Currency must be a three-letter uppercase code');
  if(typeof d.date!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(d.date)||!Number.isFinite(Date.parse(d.date))||new Date(d.date).toISOString().slice(0,19)!==d.date.slice(0,19)) throw new Error('Explicit valid UTC timestamp required');
  if(typeof d.groupId!=='string'||!d.groupId) throw new Error('Group ID required');
  const total=currencyCents(d.amount,d.currency); if(total<=0n) throw new Error('Expense must be positive');
  if(!Array.isArray(d.shares)||!d.shares.length||d.shares.length>100) throw new Error('1–100 explicit shares required');
  const seen=new Set<string>(); let paid=0n,owed=0n;
  const shares=d.shares.map(s=>{if(typeof s.userId!=='string'||!s.userId||seen.has(s.userId))throw new Error('Unique user IDs required');seen.add(s.userId);paid+=currencyCents(s.paid,d.currency);owed+=currencyCents(s.owed,d.currency);return {userId:s.userId,paid:money(cents(s.paid)),owed:money(cents(s.owed))};}).sort((a,b)=>a.userId.localeCompare(b.userId));
  if(paid!==total||owed!==total)throw new Error('Paid shares and owed shares must each sum to the total');
  if(d.notes!==undefined&&(typeof d.notes!=='string'||d.notes.length>2000||d.notes.includes('[expense-mcp:')))throw new Error('Invalid notes');
  if(d.categoryId!==undefined&&(typeof d.categoryId!=='string'||! /^[1-9]\d{0,15}$/.test(d.categoryId)||!Number.isSafeInteger(Number(d.categoryId))))throw Error('Invalid category ID');
  if(d.repeatInterval!==undefined&&!isRepeatInterval(d.repeatInterval))throw Error('Invalid recurrence');
  return {sourceRef:d.sourceRef.trim(),description:d.description.trim(),amount:money(total),currency:d.currency,date:new Date(d.date).toISOString(),groupId:d.groupId,shares,notes:d.notes??'',...(d.categoryId!==undefined?{categoryId:d.categoryId}:{}),...(d.repeatInterval!==undefined?{repeatInterval:d.repeatInterval}:{})};
}
export function equalShares(amount:string, userIds:string[], payerId:string,currency='USD'):Share[]{
  if(!Array.isArray(userIds)||!userIds.length||userIds.length>100||userIds.some(id=>typeof id!=='string'||!id.trim())||new Set(userIds).size!==userIds.length||!userIds.includes(payerId))throw new Error('Unique participants including payer required');
  const total=currencyCents(amount,currency), n=BigInt(userIds.length),unit=currencyScale(currency)===0?100n:1n,units=total/unit;if(total<=0n)throw Error('Expense must be positive');return userIds.map((userId,i)=>({userId,paid:money(userId===payerId?total:0n),owed:money((units/n+(BigInt(i)<units%n?1n:0n))*unit)}));
}
export function matches(d:Draft,e:Expense,marker:string):boolean{
  try{return !e.deleted&&e.payment!==true&&d.groupId===e.groupId&&d.description===e.description&&d.currency===e.currency&&(d.categoryId===undefined||d.categoryId===e.category?.id)&&cents(d.amount)===cents(e.amount)&&Date.parse(d.date)===Date.parse(e.date)&&e.notes.split(/\r?\n/).includes(marker)&&JSON.stringify(d.shares)===JSON.stringify(e.shares.map(s=>({userId:s.userId,paid:money(cents(s.paid)),owed:money(cents(s.owed))})).sort((a,b)=>a.userId.localeCompare(b.userId)));}catch{return false;}
}
