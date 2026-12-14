import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareCreate,prepareBatch,prepareExisting,planDigest,matchesBefore,matchesAfter,verifyCreated} from '../integrations/sites/expense-plans.ts';
import type {Draft,Expense} from '../src/domain.ts';

const d:Draft={sourceRef:'order:synthetic-1',description:'Demo meal',amount:'10.01',currency:'INR',date:'2026-01-01T00:00:00Z',groupId:'1',shares:[{userId:'1',paid:'10.01',owed:'5.01'},{userId:'2',paid:'0',owed:'5'}]};
const e:Expense={id:'10',description:d.description,amount:d.amount,currency:d.currency,date:d.date,groupId:d.groupId,shares:d.shares,notes:'',deleted:false,payment:false,updatedAt:'2026-01-02T00:00:00Z'};
test('portable create uses exact shares and stable approval digest',async()=>{
  const p=prepareCreate(d);
  assert.equal(await planDigest(p),await planDigest(prepareCreate({...d,shares:[...d.shares].reverse()})));
  assert.notEqual(await planDigest(p),await planDigest(prepareCreate({...d,description:'Different'})));
  assert.throws(()=>prepareCreate({...d,amount:'10.02'}));
  assert.throws(()=>prepareCreate({...d,groupId:'-1'}));
  assert.throws(()=>prepareCreate({...d,notes:'[expense-mcp:forged]'}));
  assert.throws(()=>prepareCreate({...d,notes:'x'.repeat(1001)}));
  assert.notEqual(await planDigest(p),await planDigest(prepareCreate({...d,notes:'Fictional breakdown'})));
  assert.notEqual(await planDigest(p),await planDigest(prepareCreate({...d,categoryId:'12'})));
  assert.doesNotThrow(()=>prepareCreate({...d,groupId:'0'}));
});
test('batch plans are ordered, bounded and reject repeated source references',async()=>{
  const other={...d,sourceRef:'order:synthetic-2'};
  assert.throws(()=>prepareBatch([d,d]));
  assert.throws(()=>prepareBatch([]));
  assert.throws(()=>prepareBatch(Array.from({length:21},(_,i)=>({...d,sourceRef:'order:synthetic-'+i}))));
  assert.notEqual(await planDigest(prepareBatch([d,other])),await planDigest(prepareBatch([other,d])));
});
test('update binds exact target and revision; checks read-back',async()=>{
  const p=prepareExisting(e,'update',{description:'Revised'});
  assert.equal(matchesBefore(p,e),true);
  assert.equal(matchesBefore(p,{...e,id:'11'}),false);
  assert.equal(matchesBefore(p,{...e,updatedAt:'2026-01-03T00:00:00Z'}),false);
  assert.equal(matchesAfter(p,{...e,description:'Revised',updatedAt:'2026-01-03T00:00:00Z'}),true);
  assert.equal(matchesAfter(p,e),false);
  assert.equal(matchesAfter(p,{...e,description:'Revised',payment:true}),false);
  assert.throws(()=>prepareExisting(e,'update',{amount:'12'}));
  assert.throws(()=>prepareExisting(e,'update',{amount:'12',shares:[{userId:'3',paid:'12',owed:'12'}]}));
});
test('delete and restore are separate verified transitions; settlements refused',async()=>{
  const p=prepareExisting(e,'delete');
  const deleted={...e,deleted:true,updatedAt:'2026-01-03T00:00:00Z'};
  assert.equal(matchesAfter(p,deleted),true);
  assert.equal(matchesAfter(p,e),false);
  const restore=prepareExisting(deleted,'restore');
  assert.equal(matchesAfter(restore,e),true);
  assert.notEqual(await planDigest(p),await planDigest(restore));
  assert.throws(()=>prepareExisting(e,'restore'));
  assert.throws(()=>prepareExisting({...e,payment:true},'delete'));
  assert.throws(()=>prepareExisting({...e,payment:undefined},'delete'));
});
test('creation verification requires exact ID, shares and marker; no unknown payment type',()=>{
  const marker='[expense-mcp:synthetic-op]';
  const actual={...e,notes:marker};
  assert.equal(verifyCreated(d,actual,'10',marker),true);
  assert.equal(verifyCreated(d,actual,'11',marker),false);
  assert.equal(verifyCreated(d,{...actual,notes:''},'10',marker),false);
  assert.equal(verifyCreated(d,{...actual,payment:undefined},'10',marker),false);
  assert.equal(verifyCreated(d,{...actual,deleted:true},'10',marker),false);
});

test('v22 creation metadata must match provider read-back',()=>{
  const marker='[expense-mcp:00000000-0000-4000-8000-000000000001:0]';
  const draft={...d,notes:'Fictional note',categoryId:'12'};
  const actual={...e,category:{id:'12',name:'Fictional category'},notes:'Fictional note\n'+marker,notesAvailable:true};
  assert.equal(verifyCreated(draft,actual,'10',marker),true);
  assert.equal(verifyCreated(draft,{...actual,notes:marker},'10',marker),false);
  assert.equal(verifyCreated(draft,{...actual,category:{id:'11',name:'Other'}},'10',marker),false);
});
