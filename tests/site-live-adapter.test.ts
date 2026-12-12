import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {SiteExecutionAdapter,ConfirmedWriteNotApplied,SourceConflict} from '../integrations/sites/live-adapter.ts';
import {InChatConfirmation} from '../integrations/sites/in-chat-confirmation.ts';
import {ChatBookkeeping,renderReviewSummary} from '../integrations/sites/chat-bookkeeping.ts';
import type {Database,Statement,Host} from '../integrations/sites/live-adapter.ts';
import type {ExpenseProvider,Draft,Expense} from '../src/domain.ts';

class FakeD1 implements Database{
  db=new DatabaseSync(':memory:');
  prepare(sql:string):Statement{
    const db=this.db;
    const make=(values:(string|number|null)[]):Statement=>({
      bind:(...v)=>make(v),
      first:async<T>()=>(db.prepare(sql).get(...values)??null) as T|null,
      run:async()=>({success:true,meta:{changes:Number(db.prepare(sql).run(...values).changes)}})
    });return make([]);
  }
  async batch(statements:Statement[]){
    this.db.exec('BEGIN IMMEDIATE');
    try{const results=[];for(const s of statements)results.push(await s.run());this.db.exec('COMMIT');return results;}
    catch(e){this.db.exec('ROLLBACK');throw e;}
  }
}
const draft:Draft={sourceRef:'order:fixture-a',description:'Demo lunch',amount:'10.01',currency:'INR',date:'2026-01-01T00:00:00Z',groupId:'1',shares:[{userId:'1',paid:'10.01',owed:'5.01'},{userId:'2',paid:'0.00',owed:'5.00'}]};
const expense:Expense={id:'10',description:'Existing demo',amount:draft.amount,currency:draft.currency,date:draft.date,groupId:'1',shares:draft.shares,notes:'fixture notes',deleted:false,payment:false,hasReceipt:false,updatedAt:'2026-01-02T00:00:00Z'};
async function fixture(){
  const db=new FakeD1(),rows=new Map<string,Expense>([['10',structuredClone(expense)]]);
  let count=0,approval=true,enabled=true,owner='owner-a',account='1',providerAccount='1',failAfterWrite=false,failBeforeWrite=false,emptyReadback=false,failAt=0;
  const write=()=>{count++;if(failBeforeWrite||count===failAt)throw Error('simulated failure');};
  const finish=()=>{if(failAfterWrite)throw Error('simulated lost response');};
  const provider:ExpenseProvider={
    id:'splitwise',accountId:async()=>providerAccount,capabilities:()=>[],
    listGroups:async()=>[{id:'1',members:[{id:'1'},{id:'2'}]}],
    listFriends:async()=>[{id:'2'}],
    listExpenses:async()=>[...rows.values()].map(x=>structuredClone(x)),
    getExpense:async(id)=>{if(emptyReadback&&count>0)throw Error('read failure');const e=rows.get(id);if(!e)throw Error('not found');return structuredClone(e);},
    createExpense:async(d,marker)=>{write();const id=String(100+count);const {sourceRef:_,...rest}=d;rows.set(id,{...rest,id,notes:marker,deleted:false,payment:false,hasReceipt:false,updatedAt:'2026-01-03T00:00:00Z'});finish();return id;},
    updateExpense:async(id,p)=>{write();rows.set(id,{...rows.get(id)!,...p,updatedAt:'2026-01-03T00:00:00Z'});finish();},
    deleteExpense:async(id)=>{write();rows.set(id,{...rows.get(id)!,deleted:true,updatedAt:'2026-01-03T00:00:00Z'});finish();},
    restoreExpense:async(id)=>{write();rows.set(id,{...rows.get(id)!,deleted:false,updatedAt:'2026-01-04T00:00:00Z'});finish();}
  };
  const host:Host={requireOwner:async()=>{if(!owner)throw Error('not owner');return {owner,account};},writesEnabled:async()=>enabled,verifyOwnerReview:async()=>approval};
  const adapter=new SiteExecutionAdapter(db,provider,host);await adapter.migrate();
  return {db,adapter,provider,host,rows,get count(){return count;},set approval(v:boolean){approval=v;},set enabled(v:boolean){enabled=v;},set owner(v:string){owner=v;},set account(v:string){account=v;},set providerAccount(v:string){providerAccount=v;},set failAfterWrite(v:boolean){failAfterWrite=v;},set failBeforeWrite(v:boolean){failBeforeWrite=v;},set emptyReadback(v:boolean){emptyReadback=v;},set failAt(v:number){failAt=v;}};
}
test('owner review required; exact create verified, approval replay and source duplicates blocked',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewCreate(draft);assert.equal(f.count,0);
    f.approval=false;await assert.rejects(f.adapter.approveAndExecute(p.id));assert.equal(f.count,0);
    f.approval=true;f.enabled=false;await assert.rejects(f.adapter.approveAndExecute(p.id));assert.equal(f.count,0);
    f.enabled=true;const result=await f.adapter.approveAndExecute(p.id);assert.equal(result.state,'verified');assert.equal(f.count,1);
    assert.equal((await f.adapter.approveAndExecute(p.id)).state,'verified');assert.equal(f.count,1);
    await assert.rejects(f.adapter.previewCreate(draft));
  }finally{f.db.db.close();}
});
test('update delete restore and exact retained metadata',async()=>{
  const f=await fixture();try{
    for(const [kind,patch] of [['update',{description:'Revised demo'}],['delete',undefined],['restore',undefined]] as const){
      const p=await f.adapter.previewExisting('10',kind,patch);assert.equal((await f.adapter.approveAndExecute(p.id)).state,'verified');
    }
    assert.equal(f.count,3);assert.equal(f.rows.get('10')?.deleted,false);assert.equal(f.rows.get('10')?.notes,'fixture notes');assert.equal(f.rows.get('10')?.description,'Revised demo');
  }finally{f.db.db.close();}
});
test('stale snapshot, payment classification, wrong owner and wrong provider account blocked',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewExisting('10','delete');f.owner='other';await assert.rejects(f.adapter.approveAndExecute(p.id));f.owner='owner-a';
    f.rows.get('10')!.notes='changed externally';assert.equal((await f.adapter.approveAndExecute(p.id)).state,'blocked');
    f.rows.get('10')!.payment=true;await assert.rejects(f.adapter.previewExisting('10','delete'));
    f.providerAccount='99';await assert.rejects(f.adapter.previewCreate(draft));assert.equal(f.count,0);
  }finally{f.db.db.close();}
});
test('unknown outcome locks account, no retry after lost response',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewCreate(draft);f.failAfterWrite=true;
    assert.equal((await f.adapter.approveAndExecute(p.id)).state,'unknown');assert.equal(f.count,1);
    assert.equal((await f.adapter.approveAndExecute(p.id)).state,'unknown');assert.equal(f.count,1);
    const other=await f.adapter.previewExisting('10','delete');await assert.rejects(f.adapter.approveAndExecute(other.id));assert.equal(f.count,1);
  }finally{f.db.db.close();}
});
test('batch stops after uncertain item and preserves verified first item',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewBatch([draft,{...draft,sourceRef:'fixture-b',description:'Demo train'},{...draft,sourceRef:'fixture-c',description:'Demo museum'}]);
    f.failAt=2;const r=await f.adapter.approveAndExecute(p.id);assert.equal(r.state,'unknown');assert.deepEqual(r.items.map(x=>x.state),['verified','unknown','pending']);assert.equal(f.count,2);
  }finally{f.db.db.close();}
});
test('duplicate, wrong participants, and unsupported fields rejected without writes',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewCreate({...draft,description:expense.description});assert.equal((await f.adapter.approveAndExecute(p.id)).state,'blocked');
    const q=await f.adapter.previewCreate({...draft,sourceRef:'fixture-b',shares:[{userId:'3',paid:'10.01',owed:'10.01'}]});assert.equal((await f.adapter.approveAndExecute(q.id)).state,'blocked');
    await assert.rejects(f.adapter.previewCreate({...draft,sourceRef:'fixture-c',payment:true} as Draft));assert.equal(f.count,0);
  }finally{f.db.db.close();}
});
test('cancel releases only unsent sources; expired approval cannot execute',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewCreate(draft);await f.adapter.cancel(p.id);const q=await f.adapter.previewCreate(draft);
    f.db.db.prepare('UPDATE emcp_v12_operations SET expires=0 WHERE id=?').run(q.id);await assert.rejects(f.adapter.approveAndExecute(q.id));assert.equal(f.count,0);
  }finally{f.db.db.close();}
});

test('unknown creation can only be unlocked by matching observed remote ID and marker',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewCreate(draft);f.failAfterWrite=true;
    assert.equal((await f.adapter.approveAndExecute(p.id)).state,'unknown');
    await assert.rejects(f.adapter.reconcileUnknown(p.id,'10'));
    assert.equal((await f.adapter.reconcileUnknown(p.id,'101')).state,'verified');
    assert.equal(f.count,1);
  }finally{f.db.db.close();}
});

test('v14 native creation fails closed without trusted approval and returns actual receipt after approval',async()=>{
  const f=await fixture();try{
    const chat=new ChatBookkeeping(f.db,f.provider,f.host);
    let consumed=false;
    const native={...f.host,consumeNativeCreateApproval:async()=>false};
    await assert.rejects(chat.createApprovedInChat(draft,native));
    assert.equal(f.count,0);
    const approved={...f.host,consumeNativeCreateApproval:async(plan:unknown)=>{if(consumed)return false;consumed=true;return (plan as {kind:string}).kind==='create';}};
    const r=await chat.createApprovedInChat(draft,approved);
    assert.equal(r.verified,true);assert.equal(r.items[0].receipt?.expenseId,'101');
    assert.equal(r.items[0].receipt?.amount,'10.01');assert.deepEqual(r.items[0].receipt?.shares,draft.shares);
    assert.equal(f.count,1);
    await assert.rejects(chat.createApprovedInChat(draft,approved));assert.equal(f.count,1);
    await assert.rejects(chat.createApprovedInChat(draft,{...native,consumeNativeCreateApproval:async()=>true}));assert.equal(f.count,1);
  }finally{f.db.db.close();}
});
test('v14 reviewed change respects digest and owner gate, reports actual revised record',async()=>{
  const f=await fixture();try{
    const chat=new ChatBookkeeping(f.db,f.provider,f.host);
    const p=await f.adapter.previewExisting('10','update',{description:'Corrected demo'});
    await assert.rejects(chat.executeReviewed(p.id,'wrong'));f.approval=false;
    await assert.rejects(chat.executeReviewed(p.id,p.digest));assert.equal(f.count,0);
    f.approval=true;const r=await chat.executeReviewed(p.id,p.digest);
    assert.equal(r.verified,true);assert.equal(r.items[0].receipt?.description,'Corrected demo');
    assert.equal(f.count,1);
  }finally{f.db.db.close();}
});
test('v14 failed read-back never presents requested draft as verified expense',async()=>{
  const f=await fixture();try{
    const chat=new ChatBookkeeping(f.db,f.provider,f.host);
    const p=await f.adapter.previewCreate(draft);f.emptyReadback=true;
    const r=await chat.executeReviewed(p.id,p.digest);
    assert.equal(r.state,'unknown');assert.equal(r.verified,false);
    assert.equal(r.items[0].receipt,undefined);assert.equal(f.count,1);
  }finally{f.db.db.close();}
});
test('v14 partial batch shows only verified item receipt',async()=>{
  const f=await fixture();try{
    const chat=new ChatBookkeeping(f.db,f.provider,f.host);
    const p=await f.adapter.previewBatch([draft,{...draft,sourceRef:'fixture-b',description:'Demo train'}]);
    f.failAt=2;const r=await chat.executeReviewed(p.id,p.digest);
    assert.equal(r.verified,false);assert.equal(r.state,'unknown');
    assert.equal(r.items[0].receipt?.amount,'10.01');assert.equal(r.items[1].receipt,undefined);
    assert.equal(f.count,2);
  }finally{f.db.db.close();}
});

test('v14 fallback shows readable shares without exposing raw source references or HTML',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewCreate({...draft,description:'<script>test</script>'});
    const html=renderReviewSummary(p.plan,{'1':'Demo & owner','2':'Demo friend'});
    assert.ok(html.includes('&lt;script&gt;test&lt;/script&gt;'));
    assert.ok(html.includes('Demo &amp; owner'));
    assert.ok(html.includes('5.01'));
    assert.ok(!html.includes('<script>'));
    assert.ok(!html.includes(draft.sourceRef));
    assert.equal(f.count,0);
  }finally{f.db.db.close();}
});

test('v16 requires real interactive capability and explicit accept, then returns verified receipt',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewCreate(draft);
    let enabled=false,reply:unknown={action:'accept',content:{confirm:true}},calls=0;
    const chat=new InChatConfirmation(f.db,f.provider,{...f.host,canElicitOwnerConfirmation:async()=>enabled,
      reviewNames:async()=>({'1':'Demo owner','2':'Demo friend'}),
      elicitOwnerConfirmation:async(form,review)=>{calls++;assert.equal(review.digest,p.digest);assert.ok(form.message.includes('INR 10.01'));assert.ok(form.message.includes('Demo friend'));assert.equal(f.count,0);return reply;}});
    assert.equal((await chat.confirm(p.id)).state,'approval_unavailable');assert.equal(calls,0);
    enabled=true;
    for(const bad of [{action:'decline'},{action:'cancel'},{action:'accept',content:{confirm:false}},{action:'accept',content:{confirm:'true'}},{confirmed:true}]){
      reply=bad;assert.equal((await chat.confirm(p.id)).state,'not_approved');assert.equal(f.count,0);
    }
    reply={action:'accept',content:{confirm:true}};
    const result=await chat.confirm(p.id);assert.equal(result.verified,true);assert.equal(f.count,1);
    assert.ok('items' in result&&result.items[0].receipt?.expenseId==='101');
    await assert.rejects(chat.confirm(p.id));assert.equal(f.count,1);
  }finally{f.db.db.close();}
});
test('v16 timeout, disabled switch or changed identity after confirmation cannot write',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewCreate(draft);
    let behavior='timeout';
    const chat=new InChatConfirmation(f.db,f.provider,{...f.host,canElicitOwnerConfirmation:async()=>true,
      elicitOwnerConfirmation:async()=>{if(behavior==='timeout')throw Error('no response');if(behavior==='identity')f.owner='other';else f.enabled=false;return {action:'accept',content:{confirm:true}};}});
    assert.equal((await chat.confirm(p.id)).state,'approval_unavailable');
    behavior='identity';assert.equal((await chat.confirm(p.id)).state,'approval_unavailable');f.owner='owner-a';
    behavior='disabled';assert.equal((await chat.confirm(p.id)).state,'approval_unavailable');
    assert.equal(f.count,0);
  }finally{f.db.db.close();}
});
test('v16 update review displays before and after; lost read-back stays uncertain',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewExisting('10','update',{description:'Changed demo'});
    const chat=new InChatConfirmation(f.db,f.provider,{...f.host,canElicitOwnerConfirmation:async()=>true,
      elicitOwnerConfirmation:async(form)=>{assert.ok(form.message.includes('Existing demo'));assert.ok(form.message.includes('Changed demo'));assert.equal(f.count,0);return {action:'accept',content:{confirm:true}};}});
    f.emptyReadback=true;
    const result=await chat.confirm(p.id);assert.equal(result.state,'unknown');assert.equal(result.verified,false);assert.equal(f.count,1);
  }finally{f.db.db.close();}
});

test('delegated write requires private owner opt-in and exact stored plan, not a model approval flag',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewCreate(draft);
    const chat=new ChatBookkeeping(f.db,f.provider,f.host);
    let optIn=false;
    const delegated={...f.host,ownerDelegationEnabled:async()=>optIn};
    f.approval=false;
    await assert.rejects(chat.executeDelegated(p.id,p.plan,delegated));assert.equal(f.count,0);
    optIn=true;
    const tampered=structuredClone(p.plan);
    if(tampered.kind!=='create')throw Error('fixture');
    tampered.draft.description='Unexpected change';
    await assert.rejects(chat.executeDelegated(p.id,tampered,delegated));assert.equal(f.count,0);
    await assert.rejects(f.adapter.approveAndExecute(p.id));assert.equal(f.count,0);
    f.enabled=false;await assert.rejects(chat.executeDelegated(p.id,p.plan,delegated));f.enabled=true;
    const result=await chat.executeDelegated(p.id,p.plan,delegated);
    assert.equal(result.verified,true);assert.equal(result.items[0].receipt?.expenseId,'101');assert.equal(f.count,1);
    await assert.rejects(chat.executeDelegated(p.id,p.plan,delegated));assert.equal(f.count,1);
    await assert.rejects(f.adapter.previewCreate(draft));assert.equal(f.count,1);
  }finally{f.db.db.close();}
});
test('delegation is bound to owner/account and rechecked before mutation',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewCreate(draft);
    const chat=new ChatBookkeeping(f.db,f.provider,f.host);
    const wrong={...f.host,requireOwner:async()=>({owner:'different-owner',account:'1'}),ownerDelegationEnabled:async()=>true};
    await assert.rejects(chat.executeDelegated(p.id,p.plan,wrong));
    let enabled=true;const delegated={...f.host,ownerDelegationEnabled:async()=>enabled};
    const read=f.provider.listGroups.bind(f.provider);
    f.provider.listGroups=async()=>{const result=await read();enabled=false;return result;};
    const result=await chat.executeDelegated(p.id,p.plan,delegated);
    assert.equal(result.state,'blocked');assert.equal(result.verified,false);assert.equal(f.count,0);
  }finally{f.db.db.close();}
});
test('delegated write still locks account when mandatory read-back fails',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewCreate(draft);
    const chat=new ChatBookkeeping(f.db,f.provider,f.host);
    const delegated={...f.host,ownerDelegationEnabled:async()=>true};
    f.emptyReadback=true;
    const result=await chat.executeDelegated(p.id,p.plan,delegated);
    assert.equal(result.state,'unknown');assert.equal(result.verified,false);
    assert.equal(result.items[0].receipt,undefined);assert.equal(f.count,1);
    await assert.rejects(chat.executeDelegated(p.id,p.plan,delegated));assert.equal(f.count,1);
  }finally{f.db.db.close();}
});

test('v18 distinct journal-backed same-price purchases are allowed; exact source and alias remain blocked',async()=>{
  const f=await fixture();try{
    const first={...draft,sourceRef:'gmail:fixture-one'};
    const second={...draft,sourceRef:'gmail:fixture-two',date:'2026-01-01T14:00:00Z'};
    const p=await f.adapter.previewCreate(first);
    assert.equal((await f.adapter.approveAndExecute(p.id)).state,'verified');
    await assert.rejects(f.adapter.previewCreate(first),e=>e instanceof SourceConflict&&e.code==='source_already_recorded');
    const alias=await f.adapter.previewCreate({...first,sourceRef:'gmail:fixture-alias'});
    const ar=await f.adapter.approveAndExecute(alias.id);
    assert.equal(ar.state,'blocked');assert.equal(ar.items[0].failureCode,'possible_duplicate');assert.equal(ar.items[0].duplicateCandidateId,'101');
    const q=await f.adapter.previewCreate(second);
    assert.equal((await f.adapter.approveAndExecute(q.id)).state,'verified');
    assert.equal(f.count,2);
    await assert.rejects(f.adapter.previewCreate(second));
  }finally{f.db.db.close();}
});
test('v18 unlinked same-price manual expense stays a possible duplicate even with different timestamp',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewCreate({...draft,sourceRef:'gmail:fixture-one',description:expense.description,date:'2026-01-01T14:00:00Z'});
    const r=await f.adapter.approveAndExecute(p.id);
    assert.equal(r.state,'blocked');assert.equal(r.items[0].failureCode,'possible_duplicate');assert.equal(f.count,0);
  }finally{f.db.db.close();}
});
test('v18 legacy blocked unsent reservation can be restaged; fresh authorization required',async()=>{
  const f=await fixture();try{
    const original=f.provider.listGroups.bind(f.provider);
    f.provider.listGroups=async()=>{throw Error('preflight unavailable');};
    const p=await f.adapter.previewCreate(draft);
    assert.equal((await f.adapter.approveAndExecute(p.id)).state,'blocked');
    // Simulate older journal without failure diagnostics.
    f.db.db.prepare('UPDATE emcp_v12_operations SET progress=? WHERE id=?').run(JSON.stringify([{index:0,state:'pending'}]),p.id);
    f.provider.listGroups=original;
    const q=await f.adapter.previewCreate(draft);
    assert.notEqual(q.id,p.id);
    assert.equal((await f.adapter.approveAndExecute(p.id)).state,'blocked');
    f.approval=false;await assert.rejects(f.adapter.approveAndExecute(q.id));assert.equal(f.count,0);
    f.approval=true;assert.equal((await f.adapter.approveAndExecute(q.id)).state,'verified');assert.equal(f.count,1);
  }finally{f.db.db.close();}
});
test('v18 trusted confirmed non-dispatch is retryable but generic failure is unknown',async()=>{
  const f=await fixture();try{
    const original=f.provider.createExpense.bind(f.provider);
    f.provider.createExpense=async()=>{throw new ConfirmedWriteNotApplied();};
    const p=await f.adapter.previewCreate(draft);
    const chat=new ChatBookkeeping(f.db,f.provider,f.host);
    const r=await chat.executeReviewed(p.id,p.digest);
    assert.equal(r.state,'blocked');assert.equal(r.items[0].failureCode,'confirmed_not_applied');assert.equal(r.items[0].retryable,true);assert.equal(f.count,0);
    const q=await f.adapter.previewCreate(draft);f.provider.createExpense=original;f.failBeforeWrite=true;
    const unknown=await f.adapter.approveAndExecute(q.id);
    assert.equal(unknown.state,'unknown');assert.equal(unknown.items[0].failureCode,'write_outcome_unknown');
    await assert.rejects(f.adapter.previewCreate(draft),e=>e instanceof SourceConflict&&e.code==='source_outcome_unknown');
  }finally{f.db.db.close();}
});
test('v18 even typed failure from a read-back cannot downgrade uncertainty',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewCreate(draft);
    f.provider.getExpense=async()=>{throw new ConfirmedWriteNotApplied();};
    const r=await f.adapter.approveAndExecute(p.id);
    assert.equal(r.state,'unknown');assert.equal(f.count,1);
    await assert.rejects(f.adapter.previewCreate(draft));
  }finally{f.db.db.close();}
});
test('v18 partially completed batch releases only proven unsent source',async()=>{
  const f=await fixture();try{
    const next={...draft,description:'Demo train',sourceRef:'order:fixture-b'};
    const original=f.provider.createExpense.bind(f.provider);
    f.provider.createExpense=async(d,m)=>{if(d.sourceRef===next.sourceRef)throw new ConfirmedWriteNotApplied();return original(d,m);};
    const p=await f.adapter.previewBatch([draft,next]);
    const r=await f.adapter.approveAndExecute(p.id);
    assert.equal(r.state,'partial');assert.equal(f.count,1);
    await assert.rejects(f.adapter.previewCreate(draft));
    const q=await f.adapter.previewCreate(next);
    f.provider.createExpense=original;
    assert.equal((await f.adapter.approveAndExecute(q.id)).state,'verified');assert.equal(f.count,2);
  }finally{f.db.db.close();}
});

test('v19 another chat recovers exact stored plan without creating another reservation or provider calls',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewCreate(draft);
    const before=f.db.db.prepare('SELECT * FROM emcp_v12_operations').all();
    const sources=f.db.db.prepare('SELECT * FROM emcp_v12_sources').all();
    let reads=0;
    const provider=new Proxy(f.provider,{get(target,key){const v=Reflect.get(target,key);if(typeof v!=='function')return v;return (...args:unknown[])=>{reads++;return Reflect.apply(v,target,args);};}});
    const chat=new ChatBookkeeping(f.db,provider,f.host);
    const delegated={...f.host,ownerDelegationEnabled:async()=>true};
    const result=await chat.getBookkeepingPlan(p.id,delegated);
    assert.equal(result.operationId,p.id);assert.deepEqual(result.plan,p.plan);
    assert.equal(result.expiresAt,new Date(p.expires).toISOString());
    assert.equal(result.eligibleForReview,true);assert.equal(result.approvalRequired,true);
    assert.equal(result.executionEligibility,'advisory_only');assert.equal(result.reason,'fresh_approval_required');
    assert.equal(reads,0);assert.equal(f.count,0);
    assert.deepEqual(f.db.db.prepare('SELECT * FROM emcp_v12_operations').all(),before);
    assert.deepEqual(f.db.db.prepare('SELECT * FROM emcp_v12_sources').all(),sources);
    const tampered=structuredClone(result.plan);
    if(tampered.kind!=='create')throw Error('fixture');tampered.draft.description='changed';
    await assert.rejects(new ChatBookkeeping(f.db,f.provider,f.host).executeDelegated(p.id,tampered,delegated));
    assert.equal(f.count,0);
  }finally{f.db.db.close();}
});
test('v19 plan read does not disclose other owner/account data and rejects integrity corruption',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewCreate(draft);
    const chat=new ChatBookkeeping(f.db,f.provider,f.host);
    const delegated={...f.host,ownerDelegationEnabled:async()=>true};
    const wrong={...delegated,requireOwner:async()=>({owner:'other',account:'1'})};
    await assert.rejects(chat.getBookkeepingPlan(p.id,wrong));
    f.owner='other';await assert.rejects(chat.getBookkeepingPlan(p.id,delegated));f.owner='owner-a';
    f.account='99';await assert.rejects(chat.getBookkeepingPlan(p.id,delegated));f.account='1';
    f.db.db.prepare('UPDATE emcp_v12_operations SET payload=? WHERE id=?').run('{}',p.id);
    await assert.rejects(chat.getBookkeepingPlan(p.id,delegated));assert.equal(f.count,0);
  }finally{f.db.db.close();}
});
test('v19 expired plan stays read-only and requires replacement, not stale execution',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewCreate(draft);
    f.db.db.prepare('UPDATE emcp_v12_operations SET expires=0 WHERE id=?').run(p.id);
    const chat=new ChatBookkeeping(f.db,f.provider,f.host);
    const delegated={...f.host,ownerDelegationEnabled:async()=>true};
    const r=await chat.getBookkeepingPlan(p.id,delegated);
    assert.deepEqual(r.plan,p.plan);assert.equal(r.expired,true);
    assert.equal(r.eligibleForReview,false);assert.equal(r.reason,'preview_expired');
    assert.equal((await f.adapter.status(p.id)).state,'previewed');
    await assert.rejects(chat.executeDelegated(p.id,r.plan,delegated));assert.equal(f.count,0);
    await assert.rejects(f.adapter.previewCreate(draft));
    await f.adapter.cancel(p.id);
    const next=await f.adapter.previewCreate(draft);
    assert.notEqual(next.id,p.id);assert.equal(f.count,0);
  }finally{f.db.db.close();}
});
test('v19 disabled writes, disabled delegation and missing reservation cannot be presented as eligible',async()=>{
  const f=await fixture();try{
    const p=await f.adapter.previewCreate(draft);
    const chat=new ChatBookkeeping(f.db,f.provider,f.host);
    const delegated={...f.host,ownerDelegationEnabled:async()=>true};
    f.enabled=false;
    assert.equal((await chat.getBookkeepingPlan(p.id,delegated)).reason,'writes_disabled');
    f.enabled=true;
    assert.equal((await chat.getBookkeepingPlan(p.id,{...delegated,ownerDelegationEnabled:async()=>false})).reason,'delegation_unavailable');
    f.db.db.prepare('DELETE FROM emcp_v12_sources WHERE operation_id=?').run(p.id);
    assert.equal((await chat.getBookkeepingPlan(p.id,delegated)).reason,'journal_inconsistent');
    assert.equal(f.count,0);
  }finally{f.db.db.close();}
});
test('v19 terminal and uncertain operations are not eligible; account lock is visible without exposing other plans',async()=>{
  const f=await fixture();try{
    const a=await f.adapter.previewCreate(draft);
    const b=await f.adapter.previewCreate({...draft,sourceRef:'order:fixture-b',description:'Demo train'});
    const chat=new ChatBookkeeping(f.db,f.provider,f.host);
    const delegated={...f.host,ownerDelegationEnabled:async()=>true};
    f.failAfterWrite=true;assert.equal((await f.adapter.approveAndExecute(a.id)).state,'unknown');
    const unknown=await chat.getBookkeepingPlan(a.id,delegated);
    assert.equal(unknown.eligibleForReview,false);assert.equal(unknown.reason,'not_previewed');
    assert.equal((await chat.getBookkeepingPlan(b.id,delegated)).reason,'account_locked');
    assert.equal((await f.adapter.reconcileUnknown(a.id,'101')).state,'verified');
    assert.equal((await chat.getBookkeepingPlan(a.id,delegated)).eligibleForReview,false);
    assert.equal((await chat.getBookkeepingPlan(b.id,delegated)).eligibleForReview,true);
    assert.equal(f.count,1);
  }finally{f.db.db.close();}
});
