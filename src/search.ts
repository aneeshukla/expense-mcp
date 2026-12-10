import { cents } from './domain.ts';
import {createHash} from 'node:crypto';
import type { Expense, ExpenseProvider, Draft } from './domain.ts';

export type SearchQuery = {groupId?:string;description?:string;currency?:string;amount?:string;datedAfter?:string;datedBefore?:string;includeDeleted?:boolean;offset?:number;limit?:number;maxPages?:number};
const PAGE=100;
function dateValue(s:string):number {const n=Date.parse(s);if(!Number.isFinite(n))throw new Error('Invalid date');return n;}
export async function searchExpenses(p:ExpenseProvider,q:SearchQuery){
  let offset=q.offset??0;const limit=q.limit??20,maxPages=q.maxPages??10;
  if(!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>100||!Number.isInteger(maxPages)||maxPages<1||maxPages>20)throw new Error('Invalid search bounds');
  const lo=q.datedAfter===undefined?-Infinity:dateValue(q.datedAfter),hi=q.datedBefore===undefined?Infinity:dateValue(q.datedBefore);
  if(lo>hi)throw new Error('Invalid date range');
  const amount=q.amount===undefined?undefined:cents(q.amount);
  const results:Expense[]=[];let scanned=0;const seen=new Set<string>();
  for(let page=0;page<maxPages;page++){
    const rows=await p.listExpenses({groupId:q.groupId,datedAfter:q.datedAfter,datedBefore:q.datedBefore,offset,limit:PAGE});
    if(rows.length>PAGE)throw new Error('Provider exceeded page size');
    for(const e of rows){
      offset++;scanned++;
      if(seen.has(e.id))continue;seen.add(e.id);
      if((q.groupId!==undefined&&e.groupId!==q.groupId)||(!q.includeDeleted&&e.deleted)||(q.currency&&e.currency!==q.currency)||(q.description&&!e.description.toLowerCase().includes(q.description.toLowerCase())))continue;
      const time=Date.parse(e.date);if(!Number.isFinite(time)||time<lo||time>hi)continue;
      if(amount!==undefined){try{if(cents(e.amount)!==amount)continue;}catch{continue;}}
      results.push(e);
      if(results.length===limit)return {expenses:results,scanned,complete:false,nextOffset:offset};
    }
    if(rows.length<PAGE)return {expenses:results,scanned,complete:true,nextOffset:null};
  }
  return {expenses:results,scanned,complete:false,nextOffset:offset};
}
function tokens(s:string){return new Set(s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)??[]);}
export function similarity(a:string,b:string){const aa=tokens(a),bb=tokens(b);const n=[...aa].filter(t=>bb.has(t)).length;return aa.size+bb.size?n/(aa.size+bb.size-n):0;}
function orderIds(notes:string){return [...notes.matchAll(/(?:^|\s)Order\s*#\s*([A-Za-z0-9._-]+)(?=\s|$)/gi)].map(m=>m[1]);}
export async function checkDuplicates(p:ExpenseProvider,d:Draft){
  const when=dateValue(d.date), window=7*86400000;
  const order=d.sourceRef.startsWith('order:')?d.sourceRef.slice(6):null;
  const candidates:{expense:Expense;reason:string;similarity:number}[]=[];
  const seen=new Set<string>();let offset=0,scanned=0,complete=false;
  // Explicit bounded scan. Amount/currency/description matches never silently suppress a payment.
  for(let page=0;page<10;page++){
    const rows=await p.listExpenses({groupId:d.groupId,datedAfter:new Date(when-window).toISOString(),datedBefore:new Date(when+window).toISOString(),limit:PAGE,offset});
    if(rows.length>PAGE)throw new Error('Provider exceeded page size');
    offset+=rows.length;scanned+=rows.length;
    for(const e of rows){
      if(seen.has(e.id))continue;seen.add(e.id);
      if(e.deleted||e.groupId!==d.groupId||e.currency!==d.currency)continue;
      const time=Date.parse(e.date);if(!Number.isFinite(time)||Math.abs(time-when)>window)continue;
      const ids=orderIds(e.notes);const score=similarity(d.description,e.description);
      if(order&&ids.includes(order)){candidates.push({expense:e,reason:'same_order_reference',similarity:score});continue;}
      if(order&&ids.length&&!ids.includes(order))continue;
      try{if(cents(e.amount)===cents(d.amount)&&score>=0.7)candidates.push({expense:e,reason:'same_amount_similar_description',similarity:score});}catch{/* Unsupported amount is not comparable. */}
    }
    if(rows.length<PAGE){complete=true;break;}
  }
  return {candidates,scanned,complete,windowDays:7,scope:'group_and_currency',warning:'Candidates require human review; no match is not proof of uniqueness.'};
}

export function duplicateFingerprint(candidates:Awaited<ReturnType<typeof checkDuplicates>>['candidates']){return createHash('sha256').update(JSON.stringify([...candidates].sort((a,b)=>a.expense.id.localeCompare(b.expense.id)))).digest('hex');}
