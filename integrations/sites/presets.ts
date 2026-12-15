import type {Database} from './live-adapter.ts';
import {currencyCents,currencyScale,money,validate} from '../../src/domain.ts';
import type {Draft} from '../../src/domain.ts';
import {z} from 'zod';
const id=z.string().regex(/^[1-9]\d{0,15}$/).refine(v=>Number.isSafeInteger(Number(v)));
const group=z.union([id,z.literal('0')]);
const name=z.string().min(1).max(80).refine(v=>v===v.trim()&&!/[\p{Cc}\p{Cf}]/u.test(v));
const currency=z.string().regex(/^[A-Z]{3}$/);
const amount=z.string().regex(/^\d{1,12}(\.\d{1,2})?$/);
const rule=z.strictObject({userId:id,weight:z.number().int().min(1).max(1000000)});
export const presetSchema=z.strictObject({name,groupId:group,currency,description:z.string().min(1).max(255),categoryId:id.optional(),rules:z.array(rule).min(1).max(100),suggestedAmount:amount.optional()});
export type Preset=z.infer<typeof presetSchema>;
type Entry={revision:string;preset:Preset};
type State={revision:string;items:Entry[]};
const initial='00000000-0000-4000-8000-000000000000';
export async function migratePresets(db:Database){
  const r=await db.prepare('CREATE TABLE IF NOT EXISTS emcp_v25_presets (owner TEXT NOT NULL, account TEXT NOT NULL, revision TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(owner,account))').run();
  if(!r.success)throw Error('Preset migration failed');
}
function checked(p:Preset,account:string):Preset{
  const v=presetSchema.parse(p);currencyScale(v.currency);
  if(v.suggestedAmount!==undefined&&currencyCents(v.suggestedAmount,v.currency)<=0n)throw Error('Invalid suggested amount');
  if(!v.rules.some(r=>r.userId===account)||new Set(v.rules.map(r=>r.userId)).size!==v.rules.length)throw Error('Unique participants including owner required');
  return v;
}
export class Presets{
  private db:Database;private owner:string;private account:string;
  constructor(db:Database,owner:string,account:string){this.db=db;this.owner=owner;this.account=account;}
  async read():Promise<State>{
    const row=await this.db.prepare('SELECT revision,payload FROM emcp_v25_presets WHERE owner=? AND account=?').bind(this.owner,this.account).first<{revision:string;payload:string}>();
    if(!row)return {revision:initial,items:[]};
    const items=JSON.parse(row.payload) as Entry[];
    if(!Array.isArray(items)||items.length>50||new Set(items.map(e=>e.preset.name)).size!==items.length)throw Error('Invalid preset state');
    return {revision:row.revision,items:items.map(e=>({revision:e.revision,preset:checked(e.preset,this.account)}))};
  }
  // Exact caller-visible data and expected revision; host must require native
  // confirmation and current-chat approval for local writes. No provider call.
  async change(expectedRevision:string,change:{preset:Preset}|{removeName:string}){
    const old=await this.read();if(old.revision!==expectedRevision)throw Error('Preset revision changed');
    const revision=crypto.randomUUID();let items:Entry[];
    if('preset' in change){const p=checked(change.preset,this.account);items=old.items.filter(e=>e.preset.name!==p.name);items.push({revision,preset:p});}
    else {const n=name.parse(change.removeName);items=old.items.filter(e=>e.preset.name!==n);if(items.length===old.items.length)throw Error('Preset missing');}
    if(items.length>50)throw Error('Preset limit reached');
    const payload=JSON.stringify(items);
    const r=old.revision===initial?await this.db.prepare('INSERT OR IGNORE INTO emcp_v25_presets VALUES(?,?,?,?)').bind(this.owner,this.account,revision,payload).run():await this.db.prepare('UPDATE emcp_v25_presets SET revision=?,payload=? WHERE owner=? AND account=? AND revision=?').bind(revision,payload,this.owner,this.account,old.revision).run();
    if(!r.success||r.meta.changes!==1)throw Error('Concurrent preset change');
    const actual=await this.read();if(actual.revision!==revision||JSON.stringify(actual.items)!==payload)throw Error('Preset read-back changed');return actual;
  }
}
export function applyPreset(p:Preset,account:string,input:{amount:string;paidShares:{userId:string;amount:string}[];sourceRef:string;date:string;description?:string}):Draft{
  p=checked(p,account);
  const total=currencyCents(input.amount,p.currency),unit=currencyScale(p.currency)===0?100n:1n;
  if(total<=0n||Date.parse(input.date)>Date.now())throw Error('Already-incurred expense required');
  const paid=new Map<string,bigint>();
  for(const s of input.paidShares){if(paid.has(s.userId)||!p.rules.some(r=>r.userId===s.userId))throw Error('Invalid payer');paid.set(s.userId,currencyCents(s.amount,p.currency));}
  const sum=p.rules.reduce((n,r)=>n+BigInt(r.weight),0n),units=total/unit;
  const shares=p.rules.map(r=>({userId:r.userId,units:units*BigInt(r.weight)/sum,remainder:units*BigInt(r.weight)%sum}));
  let leftover=units-shares.reduce((n,s)=>n+s.units,0n);
  for(const s of [...shares].sort((a,b)=>a.remainder===b.remainder?a.userId.localeCompare(b.userId):a.remainder>b.remainder?-1:1)){if(leftover>0n){s.units++;leftover--;}}
  return validate({sourceRef:input.sourceRef,description:input.description??p.description,amount:input.amount,currency:p.currency,date:input.date,groupId:p.groupId,shares:shares.map(s=>({userId:s.userId,paid:money(paid.get(s.userId)??0n),owed:money(s.units*unit)})),...(p.categoryId?{categoryId:p.categoryId}:{})});
}
