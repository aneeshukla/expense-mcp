// Portable pure calculations; never access a provider, send a write, or store receipt images.
import {currencyCents,currencyScale,money} from '../../src/domain.ts';
import type {Expense,Share} from '../../src/domain.ts';

function signed(value:string,currency:string){
  if(typeof value!=='string')throw Error('Decimal string required');
  return value.startsWith('-')?-currencyCents(value.slice(1),currency):currencyCents(value,currency);
}
function format(value:bigint){return value<0n?'-'+money(-value):money(value);}
function userId(id:string){if(!/^[1-9]\d{0,15}$/.test(id)||!Number.isSafeInteger(Number(id)))throw Error('Invalid participant');return id;}
type ReceiptLine={label:string;amount:string};
export function reviewReceipt(currency:string,total:string,lines:ReceiptLine[]){
  const expected=currencyCents(total,currency);
  if(expected<=0n||!Array.isArray(lines)||!lines.length||lines.length>100)throw Error('Invalid receipt');
  let calculated=0n;
  const normalized=lines.map(line=>{
    if(typeof line.label!=='string'||!line.label.trim()||line.label.length>160)throw Error('Invalid item label');
    const amount=signed(line.amount,currency);calculated+=amount;
    return {label:line.label,amount:format(amount)};
  });
  return {currency,printedTotal:money(expected),calculatedTotal:format(calculated),difference:format(expected-calculated),balanced:expected===calculated,lines:normalized,requiresHumanVerification:true};
}
type SplitLine=ReceiptLine&({participants:string[];allocations?:never}|{allocations:{userId:string;amount:string}[];participants?:never});
export function itemizedSplit(input:{currency:string;total:string;lines:SplitLine[];paidShares:{userId:string;amount:string}[]}){
  const {currency,total,lines,paidShares}=input,review=reviewReceipt(currency,total,lines);
  if(!review.balanced)throw Error('Receipt does not reconcile to printed total');
  const unit=currencyScale(currency)===0?100n:1n;
  const owed=new Map<string,bigint>(),paid=new Map<string,bigint>();
  const breakdown=lines.map(line=>{
    const value=signed(line.amount,currency);
    let rows:{userId:string;value:bigint}[];
    if(Array.isArray(line.participants)&&line.allocations===undefined){
      const ids=line.participants.map(userId);
      if(!ids.length||ids.length>100||new Set(ids).size!==ids.length)throw Error('Unique item participants required');
      const n=BigInt(ids.length),abs=value<0n?-value:value,units=abs/unit,sign=value<0n?-1n:1n;
      rows=ids.map((id,index)=>({userId:id,value:sign*(units/n+(BigInt(index)<units%n?1n:0n))*unit}));
    }else if(Array.isArray(line.allocations)&&line.participants===undefined){
      rows=line.allocations.map(a=>({userId:userId(a.userId),value:signed(a.amount,currency)}));
      if(!rows.length||rows.length>100||new Set(rows.map(a=>a.userId)).size!==rows.length||rows.some(a=>value>=0n?a.value<0n:a.value>0n))throw Error('Invalid item allocations');
    }else throw Error('Provide equal participants or exact allocations');
    if(rows.reduce((s,a)=>s+a.value,0n)!==value)throw Error('Item allocations do not sum to item');
    for(const a of rows)owed.set(a.userId,(owed.get(a.userId)??0n)+a.value);
    return {label:line.label,amount:format(value),allocations:rows.map(a=>({userId:a.userId,amount:format(a.value)}))};
  });
  if(!Array.isArray(paidShares)||!paidShares.length||paidShares.length>100)throw Error('Payers required');
  for(const p of paidShares){const id=userId(p.userId);if(paid.has(id))throw Error('Duplicate payer');paid.set(id,currencyCents(p.amount,currency));}
  const expected=currencyCents(total,currency);
  if([...paid.values()].reduce((s,a)=>s+a,0n)!==expected||[...owed.values()].some(v=>v<0n))throw Error('Invalid aggregate shares');
  const ids=[...new Set([...owed.keys(),...paid.keys()])].sort();
  if(ids.length>100)throw Error('Too many participants');
  const shares:Share[]=ids.map(id=>({userId:id,paid:money(paid.get(id)??0n),owed:money(owed.get(id)??0n)}));
  return {currency,total:money(expected),shares,breakdown,requiresHumanVerification:true,approvalRequiredForWrite:true};
}
type Totals={count:number;cost:bigint;ownerPaid:bigint;ownerOwed:bigint};
const blank=():Totals=>({count:0,cost:0n,ownerPaid:0n,ownerOwed:0n});
function add(a:Totals,cost:bigint,paid:bigint,owed:bigint){a.count++;a.cost+=cost;a.ownerPaid+=paid;a.ownerOwed+=owed;}
const project=(a:Totals)=>({count:a.count,totalExpenseCost:money(a.cost),ownerPaid:money(a.ownerPaid),ownerOwed:money(a.ownerOwed),ownerNetContribution:format(a.ownerPaid-a.ownerOwed)});
export function summarizeSpending(rows:Expense[],owner:string){
  const currencies=new Map<string,Totals>();
  const categories=new Map<string,{currency:string;categoryId:string|null;categoryName:string|null;totals:Totals}>();
  const members=new Map<string,{currency:string;userId:string;paid:bigint;owed:bigint}>();
  const groups=new Map<string,{currency:string;groupId:string;totals:Totals}>();
  const seen=new Set<string>();
  for(const e of rows){
    if(seen.has(e.id)||e.payment!==false||e.deleted)throw Error('Invalid report row');
    seen.add(e.id);
    const cost=currencyCents(e.amount,e.currency);
    if(cost<=0n||!Array.isArray(e.shares)||!e.shares.length||e.shares.length>100||new Set(e.shares.map(s=>s.userId)).size!==e.shares.length)throw Error('Invalid report shares');
    const shares=e.shares.map(s=>({userId:userId(s.userId),paid:currencyCents(s.paid,e.currency),owed:currencyCents(s.owed,e.currency)}));
    if(shares.reduce((s,a)=>s+a.paid,0n)!==cost||shares.reduce((s,a)=>s+a.owed,0n)!==cost)throw Error('Unbalanced report expense');
    const p=shares.find(s=>s.userId===owner),paid=p?.paid??0n,owed=p?.owed??0n;
    const cur=currencies.get(e.currency)??blank();add(cur,cost,paid,owed);currencies.set(e.currency,cur);
    const ck=e.currency+'|'+(e.category?.id??''),cat=categories.get(ck)??{currency:e.currency,categoryId:e.category?.id??null,categoryName:e.category?.name??null,totals:blank()};
    add(cat.totals,cost,paid,owed);categories.set(ck,cat);
    const gk=e.currency+'|'+e.groupId,g=groups.get(gk)??{currency:e.currency,groupId:e.groupId,totals:blank()};
    add(g.totals,cost,paid,owed);groups.set(gk,g);
    for(const s of shares){const key=e.currency+'|'+s.userId,m=members.get(key)??{currency:e.currency,userId:s.userId,paid:0n,owed:0n};m.paid+=s.paid;m.owed+=s.owed;members.set(key,m);}
  }
  return {currencies:[...currencies].map(([currency,t])=>({currency,...project(t)})),categories:[...categories.values()].map(({totals,...v})=>({...v,...project(totals)})),groups:[...groups.values()].map(({totals,...v})=>({...v,...project(totals)})),participants:[...members.values()].map(m=>({currency:m.currency,userId:m.userId,paid:money(m.paid),owed:money(m.owed)}))};
}
