import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import type {Database,Statement} from '../integrations/sites/live-adapter.ts';
import {ConfirmedWriteNotApplied} from '../integrations/sites/live-adapter.ts';
import {createSiteTools,migrateSite} from '../integrations/sites/site-tools.ts';
import type {SiteBindings} from '../integrations/sites/site-tools.ts';
import {migrateTransport,quotaFetch,quotaStatus} from '../integrations/sites/site-transport.ts';

class TestDatabase implements Database {
  sqlite=new DatabaseSync(':memory:');
  prepare(sql:string):Statement {
    const stmt=this.sqlite.prepare(sql);
    const build=(values:(string|number|null)[]):Statement=>({
      bind:(...next)=>build(next),
      first:async <T>()=>(stmt.get(...values)??null) as T|null,
      run:async()=>({success:true,meta:{changes:Number(stmt.run(...values).changes)}})
    });
    return build([]);
  }
  async batch(statements:Statement[]){
    this.sqlite.exec('BEGIN IMMEDIATE');
    try{const out=[];for(const s of statements)out.push(await s.run());this.sqlite.exec('COMMIT');return out;}
    catch(e){this.sqlite.exec('ROLLBACK');throw e;}
  }
}
const json=(v:unknown,status=200)=>new Response(JSON.stringify(v),{status,headers:{'Content-Type':'application/json'}});
const draft={sourceRef:'gmail:fictional-message-1',description:'Fictional lunch',amount:'12.34',currency:'USD',date:'2025-01-01T12:00:00.000Z',groupId:'0',shares:[{userId:'1',paid:'12.34',owed:'6.17'},{userId:'2',paid:'0.00',owed:'6.17'}]};
async function setup(){
  const db=new TestDatabase(),rows:Record<string,unknown>[]=[];
  const state={owner:'fixture-owner',account:'1',connection:'fixture-connection',readsEnabled:false,writesEnabled:false,delegationEnabled:false,askBeforeWritesVerified:false,requests:0,posts:0,loseResponse:false,remoteAccount:'1'};
  const request:typeof fetch=async(input,init)=>{
    const url=new URL(String(input));state.requests++;
    const endpoint=url.pathname.split('/').slice(3).join('/');
    if(endpoint==='get_current_user')return json({user:{id:state.remoteAccount}});
    if(endpoint==='get_friends')return json({friends:[{id:2,first_name:'Fictional',last_name:'Friend'}]});
    if(endpoint==='get_groups')return json({groups:[]});
    if(endpoint==='get_expenses')return json({expenses:rows.slice(Number(url.searchParams.get('offset')??0),Number(url.searchParams.get('offset')??0)+Number(url.searchParams.get('limit')??20))});
    if(endpoint.startsWith('get_expense/'))return json({expense:rows.find(r=>String(r.id)===endpoint.split('/')[1])});
    if(endpoint==='create_expense'){
      state.posts++;const p=JSON.parse(String(init?.body));
      const e={id:100+state.posts,cost:p.cost,description:p.description,date:p.date,currency_code:p.currency_code,group_id:p.group_id,details:p.details,deleted_at:null,payment:false,receipt:null,updated_at:'2025-01-01T13:00:00Z',users:[0,1].map(i=>({user_id:p['users__'+i+'__user_id'],paid_share:p['users__'+i+'__paid_share'],owed_share:p['users__'+i+'__owed_share']}))};
      rows.push(e);if(state.loseResponse)throw Error('fictional lost response');return json({expenses:[e]});
    }
    throw Error('Unexpected fixture endpoint');
  };
  const b:SiteBindings={db,ownerId:'fixture-owner',accountId:'1',connectionId:'fixture-connection',apiKey:'synthetic-not-a-secret',requireAuthenticatedConnection:async()=>({owner:state.owner,account:state.account,connection:state.connection}),controls:async()=>({readsEnabled:state.readsEnabled,writesEnabled:state.writesEnabled,delegationEnabled:state.delegationEnabled,askBeforeWritesVerified:state.askBeforeWritesVerified}),request};
  await migrateSite(b);await migrateSite(b);
  const tools=createSiteTools(b);
  const call=async(name:string,args:unknown={})=>await tools[name].invoke(args) as any;
  const enable=()=>{state.readsEnabled=true;state.writesEnabled=true;state.delegationEnabled=true;state.askBeforeWritesVerified=true;};
  return {db,state,b,tools,call,enable,rows};
}
test('v20 fresh install defaults controlled by trusted owner; no provider dispatch until enabled',async()=>{
  const f=await setup();try{
    const info=await f.call('get_expense_mcp_info');assert.equal(info.version,'20.0-beta.1');assert.equal(info.quota.used,0);
    assert.ok((await f.call('check_splitwise_connection')).error);assert.equal(f.state.requests,0);
    assert.equal((await f.call('get_confirmation_probe_status',{code:'123456'})).executed,false);
    assert.equal((await f.call('run_confirmation_probe',{code:'123456'})).executed,true);
    assert.equal((await f.call('get_confirmation_probe_status',{code:'123456'})).executed,true);
    assert.equal(f.tools.run_confirmation_probe.annotations.readOnlyHint,false);
    assert.equal(f.tools.execute_bookkeeping.annotations.destructiveHint,true);
    assert.equal(f.tools.get_bookkeeping_plan.annotations.readOnlyHint,true);
    f.state.connection='wrong';assert.ok((await f.call('get_expense_mcp_info')).error);assert.ok((await f.call('run_confirmation_probe',{code:'123457'})).error);
    f.state.connection='fixture-connection';assert.equal((await f.call('get_confirmation_probe_status',{code:'123457'})).executed,false);
    f.state.owner='wrong';assert.ok((await f.call('get_expense_mcp_info')).error);
    assert.equal(f.state.requests,0);
  }finally{f.db.sqlite.close();}
});
test('v20 complete synthetic install, preview, cross-chat retrieval, approved execute, persistent receipt and distinct purchase',async()=>{
  const f=await setup();try{
    f.enable();assert.equal((await f.call('check_splitwise_connection')).connected,true);
    const p=await f.call('preview_live_expense_create',draft);assert.ok(p.operationId);assert.equal(f.state.posts,0);
    const other=createSiteTools(f.b);const count=f.state.requests;
    const recovered=await other.get_bookkeeping_plan.invoke({operationId:p.operationId}) as any;
    assert.deepEqual(recovered.plan,p.plan);assert.equal(recovered.eligibleForReview,true);assert.equal(f.state.requests,count);
    const wrong=structuredClone(p.plan);wrong.draft.description='Changed';
    assert.ok((await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:wrong})).error);assert.equal(f.state.posts,0);
    f.state.askBeforeWritesVerified=false;assert.ok((await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan})).error);assert.equal(f.state.posts,0);
    f.state.askBeforeWritesVerified=true;
    const result=await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan});assert.equal(result.verified,true);assert.equal(f.state.posts,1);
    const status=await other.get_bookkeeping_status.invoke({operationId:p.operationId}) as any;
    assert.equal(status.state,'verified');assert.equal(status.items[0].receipt.expenseId,'101');assert.equal(status.items[0].receipt.amount,'12.34');
    assert.equal((await f.call('preview_live_expense_create',draft)).error,'source_already_recorded');
    assert.ok((await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan})).error);assert.equal(f.state.posts,1);
    const next=await f.call('preview_live_expense_create',{...draft,sourceRef:'gmail:fictional-message-2',date:'2025-01-01T14:00:00.000Z'});
    assert.equal((await f.call('execute_bookkeeping',{operationId:next.operationId,expectedPlan:next.plan})).verified,true);assert.equal(f.state.posts,2);
    assert.equal((await f.call('list_expenses',{datedAfter:'2025-01-01T00:00:00Z',datedBefore:'2025-01-02T00:00:00Z',includeDetails:true})).expenses.length,2);
    assert.equal((await f.call('get_expense_mcp_info')).quota.used,f.state.requests);
    assert.ok((await f.call('preview_live_expense_create',{...draft,notes:'arbitrary'})).error);
  }finally{f.db.sqlite.close();}
});
test('v20 lost response locks account and owner cannot retry uncertain operation',async()=>{
  const f=await setup();try{
    f.enable();const p=await f.call('preview_live_expense_create',draft);f.state.loseResponse=true;
    const r=await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan});assert.equal(r.state,'unknown');assert.equal(f.state.posts,1);
    assert.equal((await f.call('preview_live_expense_create',draft)).error,'source_outcome_unknown');
    assert.ok((await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan})).error);assert.equal(f.state.posts,1);
    assert.equal((await f.call('reconcile_bookkeeping_outcome',{operationId:p.operationId,observedRemoteId:'101'})).state,'verified');
    assert.equal((await f.call('get_bookkeeping_status',{operationId:p.operationId})).items[0].receipt.expenseId,'101');assert.equal(f.state.posts,1);
  }finally{f.db.sqlite.close();}
});
test('v20 account mismatch and disabled delegation prevent live mutation',async()=>{
  const f=await setup();try{
    f.enable();f.state.remoteAccount='9';assert.ok((await f.call('preview_live_expense_create',draft)).error);assert.equal(f.state.posts,0);
    f.state.remoteAccount='1';const p=await f.call('preview_live_expense_create',draft);
    f.state.delegationEnabled=false;
    assert.equal((await f.call('get_bookkeeping_plan',{operationId:p.operationId})).eligibleForReview,false);
    assert.ok((await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan})).error);assert.equal(f.state.posts,0);
  }finally{f.db.sqlite.close();}
});
test('v20 quota is persistent and atomic; refusal before POST is proven non-dispatch',async()=>{
  const db=new TestDatabase();try{
    await migrateTransport(db);let sent=0;const time=()=>Date.parse('2025-01-01T12:00:00Z');
    const fake:typeof fetch=async()=>{sent++;return json({});};
    const a=quotaFetch(db,'1',fake,time),b=quotaFetch(db,'1',fake,time);
    const url='https://secure.splitwise.com/api/v3.0/get_current_user';
    const result=await Promise.allSettled(Array.from({length:105},(_,i)=>(i%2?a:b)(url)));
    assert.equal(result.filter(x=>x.status==='fulfilled').length,100);assert.equal(sent,100);
    assert.equal((await quotaStatus(db,'1',time())).used,100);
    await assert.rejects(a('https://secure.splitwise.com/api/v3.0/create_expense',{method:'POST'}),ConfirmedWriteNotApplied);
    await assert.rejects(a('https://example.invalid/'));assert.equal(sent,100);
    const next=quotaFetch(db,'1',fake,()=>time()+86400000);await next(url);assert.equal(sent,101);
  }finally{db.sqlite.close();}
});
test('v20 upstream rate limit is respected without automatic retry',async()=>{
  const db=new TestDatabase();try{
    await migrateTransport(db);let sent=0;const time=()=>Date.parse('2025-01-01T12:00:00Z');
    const fake:typeof fetch=async()=>{sent++;return new Response('',{status:429,headers:{'Retry-After':'172800'}});};
    const a=quotaFetch(db,'1',fake,time),url='https://secure.splitwise.com/api/v3.0/get_current_user';
    assert.equal((await a(url)).status,429);await assert.rejects(a(url));assert.equal(sent,1);
    const b=quotaFetch(db,'1',fake,()=>time()+86400000);await assert.rejects(b(url));assert.equal(sent,1);
  }finally{db.sqlite.close();}
});

test('expense audit metadata is independent of payer and minimized on detailed get/list/search',async()=>{
  const f=await setup();try{
    f.enable();
    f.rows.push({id:201,cost:'12.34',description:'Fictional ticket',date:'2025-01-01T12:00:00Z',currency_code:'USD',group_id:0,details:'',deleted_at:null,payment:false,receipt:null,created_at:'2025-01-02T10:00:00Z',updated_at:'2025-01-03T11:00:00Z',created_by:{id:2,first_name:'Fixture',last_name:'Creator',email:'fictional@example.invalid',picture:{medium:'hidden'}},updated_by:{id:3,first_name:'Fixture',last_name:'Editor',email:'hidden@example.invalid'},users:[{user_id:1,paid_share:'12.34',owed_share:'6.17'},{user_id:2,paid_share:'0.00',owed_share:'6.17'}]});
    const expected={createdBy:{id:'2',name:'Fixture Creator'},createdAt:'2025-01-02T10:00:00.000Z',updatedBy:{id:'3',name:'Fixture Editor'},updatedAt:'2025-01-03T11:00:00Z'};
    const before=f.state.requests;
    const detail=await f.call('get_expense',{id:'201',includeDetails:true});
    assert.equal(f.state.requests-before,2); // existing account check and GET only
    for(const [k,v] of Object.entries(expected))assert.deepEqual(detail[k],v);
    assert.equal(detail.participants[0].paid,'12.34');assert.equal(detail.participants[0].id,'1');
    assert.ok(!JSON.stringify(detail).includes('example.invalid'));assert.ok(!JSON.stringify(detail).includes('picture'));
    const q={datedAfter:'2025-01-01T00:00:00Z',datedBefore:'2025-01-02T00:00:00Z',includeDetails:true};
    for(const tool of ['list_expenses','search_expenses']){
      const result=await f.call(tool,q);for(const [k,v] of Object.entries(expected))assert.deepEqual(result.expenses[0][k],v);
    }
    const minimal=await f.call('get_expense',{id:'201'});assert.equal('createdBy' in minimal,false);
    delete f.rows[0].created_by;delete f.rows[0].created_at;f.rows[0].updated_by={id:'invalid',email:'hidden@example.invalid'};
    const unknown=await f.call('get_expense',{id:'201',includeDetails:true});
    assert.equal(unknown.createdBy,null);assert.equal(unknown.createdAt,null);assert.equal(unknown.updatedBy,null);
    assert.equal(f.state.posts,0);
  }finally{f.db.sqlite.close();}
});
