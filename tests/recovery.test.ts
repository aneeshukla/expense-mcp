import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/store.ts';
import {ExpenseService} from '../src/service.ts';
import {findRecoveryCandidates} from '../src/recovery.ts';
import type {Draft,Expense,ExpenseProvider} from '../src/domain.ts';
const draft:Draft={sourceRef:'synthetic:recovery',description:'Example',amount:'10.00',currency:'USD',date:'2026-01-01T12:00:00Z',groupId:'1',shares:[{userId:'1',paid:'10.00',owed:'10.00'}]};
async function fixture(){
 const store=new Store(':memory:');const rows:Expense[]=[];let writes=0;
 const p:ExpenseProvider={id:'mock',accountId:async()=> 'a',capabilities:()=>[],listGroups:async()=>[],listFriends:async()=>[],listExpenses:async q=>rows.slice(q.offset??0,(q.offset??0)+(q.limit??100)),getExpense:async id=>rows.find(r=>r.id===id)!,createExpense:async()=>{writes++;throw Error('unexpected');}};
 const s=new ExpenseService(p,store),op=await s.preview(draft);store.transition(op.id,'previewed','sending');
 return {store,rows,s,op,get writes(){return writes;}};
}
test('crash after response: durable ID allows read-only recovery',async()=>{const f=await fixture();try{f.rows.push({...draft,id:'1',notes:'[expense-mcp:'+f.op.id+']',deleted:false});f.store.rememberRemoteId(f.op.id,'1');const r=await findRecoveryCandidates(f.s,f.op.id);assert.deepEqual(r.candidateIds,['1']);assert.equal(r.method,'recorded_remote_id');assert.equal((await f.s.status(f.op.id)).state,'sending');assert.equal(f.writes,0);await f.s.reconcile(f.op.id,'1');assert.equal((await f.s.status(f.op.id)).state,'verified');}finally{f.store.close();}});
test('crash before response: scan exact marker and fields, not similar text',async()=>{const f=await fixture();try{const notes='[expense-mcp:'+f.op.id+']';f.rows.push({...draft,id:'wrong',notes:'',deleted:false},{...draft,id:'wrong-amount',notes,amount:'11.00',deleted:false},{...draft,id:'right',notes,deleted:false});assert.deepEqual((await findRecoveryCandidates(f.s,f.op.id)).candidateIds,['right']);assert.equal(f.writes,0);}finally{f.store.close();}});
test('scan cap is explicit and does not unlock an operation',async()=>{const f=await fixture();try{for(let i=0;i<2001;i++)f.rows.push({...draft,id:String(i),notes:'',deleted:false});const r=await findRecoveryCandidates(f.s,f.op.id);assert.equal(r.complete,false);assert.equal((await f.s.status(f.op.id)).state,'sending');assert.equal(f.writes,0);}finally{f.store.close();}});
