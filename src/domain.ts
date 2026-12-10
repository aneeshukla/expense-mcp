export type Share = { userId: string; paid: string; owed: string };
export type Draft = { sourceRef: string; description: string; amount: string; currency: string; date: string; groupId: string; shares: Share[]; notes?: string };
export type Expense = Omit<Draft, 'sourceRef'|'notes'> & { id: string; notes: string; deleted: boolean; updatedAt?:string; payment?:boolean; hasReceipt?:boolean };
export interface ExpenseProvider {
  readonly id: string;
  accountId(): Promise<string>;
  capabilities(): string[];
  listGroups(): Promise<unknown[]>;
  listFriends(): Promise<unknown[]>;
  listExpenses(query: {groupId?:string;limit?:number;offset?:number;datedAfter?:string;datedBefore?:string;updatedAfter?:string;updatedBefore?:string}): Promise<Expense[]>;
  getExpense(id: string): Promise<Expense>;
  createExpense(draft: Draft, marker: string): Promise<string>;
  updateExpense?(id:string,patch:{description?:string;amount?:string;shares?:Share[]}):Promise<void>;
  deleteExpense?(id:string):Promise<void>;
  restoreExpense?(id:string):Promise<void>;
  attachReceipt?(id:string,receipt:import('./local-receipt.ts').LoadedReceipt):Promise<void>;
}
export function cents(s: string): bigint {
  if (typeof s !== 'string' || !/^\d{1,12}(\.\d{1,2})?$/.test(s)) throw new Error('Amount must be a non-negative decimal string, at most two decimal places');
  const [whole,frac=''] = s.split('.'); return BigInt(whole)*100n+BigInt(frac.padEnd(2,'0'));
}
export function money(n: bigint): string { return (n/100n).toString()+'.'+(n%100n).toString().padStart(2,'0'); }
export function validate(d: Draft): Draft {
  if (!d || typeof d.sourceRef !== 'string' || !d.sourceRef.trim() || d.sourceRef.length>256) throw new Error('Stable sourceRef required (unique transaction reference, not a newly invented ID)');
  if(typeof d.description!=='string'||!d.description.trim()||d.description.length>255) throw new Error('Description required, max 255 chars');
  if(!/^[A-Z]{3}$/.test(d.currency)) throw new Error('Currency must be a three-letter uppercase code');
  if(typeof d.date!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(d.date)||!Number.isFinite(Date.parse(d.date))||new Date(d.date).toISOString().slice(0,19)!==d.date.slice(0,19)) throw new Error('Explicit valid UTC timestamp required');
  if(typeof d.groupId!=='string'||!d.groupId) throw new Error('Group ID required');
  const total=cents(d.amount); if(total<=0n) throw new Error('Expense must be positive');
  if(!Array.isArray(d.shares)||!d.shares.length||d.shares.length>100) throw new Error('1–100 explicit shares required');
  const seen=new Set<string>(); let paid=0n,owed=0n;
  const shares=d.shares.map(s=>{if(typeof s.userId!=='string'||!s.userId||seen.has(s.userId))throw new Error('Unique user IDs required');seen.add(s.userId);paid+=cents(s.paid);owed+=cents(s.owed);return {userId:s.userId,paid:money(cents(s.paid)),owed:money(cents(s.owed))};}).sort((a,b)=>a.userId.localeCompare(b.userId));
  if(paid!==total||owed!==total)throw new Error('Paid shares and owed shares must each sum to the total');
  if(d.notes!==undefined&&(typeof d.notes!=='string'||d.notes.length>2000||d.notes.includes('[expense-mcp:')))throw new Error('Invalid notes');
  return {sourceRef:d.sourceRef.trim(),description:d.description.trim(),amount:money(total),currency:d.currency,date:new Date(d.date).toISOString(),groupId:d.groupId,shares,notes:d.notes??''};
}
export function equalShares(amount:string, userIds:string[], payerId:string):Share[]{
  if(!userIds.length||new Set(userIds).size!==userIds.length||!userIds.includes(payerId))throw new Error('Unique participants including payer required');
  const total=cents(amount), n=BigInt(userIds.length);return userIds.map((userId,i)=>({userId,paid:money(userId===payerId?total:0n),owed:money(total/n+(BigInt(i)<total%n?1n:0n))}));
}
export function matches(d:Draft,e:Expense,marker:string):boolean{
  try{return !e.deleted&&d.groupId===e.groupId&&d.description===e.description&&d.currency===e.currency&&cents(d.amount)===cents(e.amount)&&Date.parse(d.date)===Date.parse(e.date)&&e.notes.includes(marker)&&JSON.stringify(d.shares)===JSON.stringify(e.shares.map(s=>({userId:s.userId,paid:money(cents(s.paid)),owed:money(cents(s.owed))})).sort((a,b)=>a.userId.localeCompare(b.userId)));}catch{return false;}
}
