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
  const db=new TestDatabase(),rows:Record<string,unknown>[]=[],comments:Record<string,unknown>[]=[];
  let uploadBytes=new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0,0,0,0,0,1]);const stored=new Map<string,Uint8Array>();const delivered:{filename:string;mimeType:string;bytes:Uint8Array}[]=[];
  const state={failReceiptRead:false,privateFilesVerified:false,receiptReadVerified:false,receiptUploadVerified:false,recurrenceVerified:false,commentDeletionVerified:false,owner:'fixture-owner',account:'1',connection:'fixture-connection',readsEnabled:false,writesEnabled:false,delegationEnabled:false,askBeforeWritesVerified:false,requests:0,posts:0,loseResponse:false,remoteAccount:'1',commentPosts:0,updatePosts:0,loseCommentResponse:false,failCommentRead:false};
  const request:typeof fetch=async(input,init)=>{
    const url=new URL(String(input));state.requests++;
    if(url.origin==='https://splitwise.s3.amazonaws.com'){assert.equal(new Headers(init?.headers).has('Authorization'),false);assert.equal(init?.credentials,'omit');if(state.failReceiptRead)return new Response('',{status:503});const bytes=stored.get(url.pathname.split('/')[4]);return bytes?new Response(bytes,{headers:{'Content-Type':'image/png'}}):new Response('',{status:404});}
    const endpoint=url.pathname.split('/').slice(3).join('/');
    if(endpoint==='get_current_user')return json({user:{id:state.remoteAccount}});
    if(endpoint==='get_friends'||endpoint==='get_friend/2'){const friend={id:2,first_name:'Fictional',last_name:'Friend',email:'private@example.invalid',balance:[{currency_code:'USD',amount:'-4.00'},{currency_code:'EUR',amount:'2.00'}],groups:[{group_id:5,balance:[{currency_code:'USD',amount:'-4.00'}]}]};return json(endpoint==='get_friends'?{friends:[friend]}:{friend});}
    if(endpoint==='get_groups')return json({groups:[{id:5,name:'Fictional group',members:[{id:1,first_name:'Fixture'},{id:2,first_name:'Friend'},{id:3,first_name:'Third'}]}]});
    if(endpoint==='get_currencies')return json({currencies:[{currency_code:'USD'},{currency_code:'EUR'},{currency_code:'JPY'}]});
    if(endpoint==='get_group/5')return json({group:{id:5,name:'Fictional group',simplify_by_default:true,members:[{id:1,first_name:'Fixture',balance:[{currency_code:'USD',amount:'-4.00'}]},{id:2,first_name:'Friend',balance:[{currency_code:'USD',amount:'4.00'}]}],original_debts:[{from:1,to:2,currency_code:'USD',amount:'4.00'}],simplified_debts:[{from:1,to:2,currency_code:'USD',amount:'4.00'}]}});
    if(endpoint==='get_categories')return json({categories:[{id:10,name:'Travel',icon:'private-url',subcategories:[{id:11,name:'Bus'},{id:12,name:'Train'}]}]});
    if(endpoint==='get_notifications')return json({notifications:[{id:50,type:1,created_at:new Date().toISOString(),created_by:2,source:{type:'Expense',id:201,url:'private-url'},content:'<strong>Fixture</strong> edited<br>an expense',image_url:'private-url'}]});
    if(endpoint==='get_comments'){
      if(state.failCommentRead&&state.commentPosts>0)throw Error('fictional comment read failure');
      return json({comments:comments.filter(x=>String(x.relation_id)===url.searchParams.get('expense_id'))});
    }
    if(endpoint.startsWith('delete_comment/')){
      const row=comments.find(c=>String(c.id)===endpoint.split('/')[1]);if(!row)throw Error('Missing fixture comment');
      state.commentPosts++;row.deleted_at=new Date().toISOString();return json({comment:row});
    }
    if(endpoint==='create_comment'){
      state.commentPosts++;const p=JSON.parse(String(init?.body));
      const comment={id:300+state.commentPosts,relation_id:p.expense_id,relation_type:'ExpenseComment',comment_type:'User',content:p.content,created_at:new Date().toISOString(),deleted_at:null,user:{id:1,first_name:'Fixture',email:'private@example.invalid'}};
      comments.push(comment);if(state.loseCommentResponse)throw Error('fictional lost response');return json({comment});
    }
    if(endpoint.startsWith('update_expense/')){
      state.updatePosts++;const e=rows.find(r=>String(r.id)===endpoint.split('/')[1]);if(!e)throw Error('fixture expense missing');
      if(init?.body instanceof FormData){const file=init.body.get('receipt');assert.ok(file instanceof Blob);stored.set(String(e.id),new Uint8Array(await file.arrayBuffer()));e.receipt={original:'https://splitwise.s3.amazonaws.com/uploads/expense/receipt/'+e.id+'/fixture.png'};e.updated_at=new Date().toISOString();return json({expenses:[e]});}
      const p=JSON.parse(String(init?.body));
      if(p.repeat_interval!==undefined){e.repeat_interval=p.repeat_interval;e.repeats=p.repeat_interval!=='never';e.next_repeat=e.repeats?new Date(Date.now()+86400000).toISOString():null;e.expense_bundle_id=e.repeats?991:null;}
      if(p.details!==undefined)e.details=p.details;
      if(p.category_id!==undefined)e.category={id:p.category_id,name:p.category_id===11?'Bus':'Train'};
      for(const key of ['description','date','group_id','currency_code','cost'])if(p[key]!==undefined)e[key]=p[key];
      if(p.users__0__user_id!==undefined){const users=[];for(let i=0;p['users__'+i+'__user_id']!==undefined;i++)users.push({user_id:p['users__'+i+'__user_id'],paid_share:p['users__'+i+'__paid_share'],owed_share:p['users__'+i+'__owed_share']});e.users=users;}
      e.updated_at=new Date().toISOString();return json({expenses:[e]});
    }
    if(endpoint==='get_expenses')return json({expenses:rows.slice(Number(url.searchParams.get('offset')??0),Number(url.searchParams.get('offset')??0)+Number(url.searchParams.get('limit')??20))});
    if(endpoint.startsWith('get_expense/'))return json({expense:rows.find(r=>String(r.id)===endpoint.split('/')[1])});
    if(endpoint==='create_expense'){
      state.posts++;const p=JSON.parse(String(init?.body));
      const e={id:100+state.posts,cost:p.cost,description:p.description,date:p.date,currency_code:p.currency_code,group_id:p.group_id,details:p.details,...(p.category_id!==undefined?{category:{id:p.category_id,name:'Bus'}}:{}),deleted_at:null,payment:false,receipt:null,updated_at:'2025-01-01T13:00:00Z',users:[0,1].map(i=>({user_id:p['users__'+i+'__user_id'],paid_share:p['users__'+i+'__paid_share'],owed_share:p['users__'+i+'__owed_share']}))};
      if(p.repeat_interval!==undefined)Object.assign(e,{repeat_interval:p.repeat_interval,repeats:p.repeat_interval!=='never',next_repeat:p.repeat_interval!=='never'?new Date(Date.now()+86400000).toISOString():null,expense_bundle_id:p.repeat_interval!=='never'?992:null});
      rows.push(e);if(state.loseResponse)throw Error('fictional lost response');return json({expenses:[e]});
    }
    throw Error('Unexpected fixture endpoint');
  };
  const b:SiteBindings={db,ownerId:'fixture-owner',accountId:'1',connectionId:'fixture-connection',apiKey:'synthetic-not-a-secret',requireAuthenticatedConnection:async()=>({owner:state.owner,account:state.account,connection:state.connection}),controls:async()=>({readsEnabled:state.readsEnabled,writesEnabled:state.writesEnabled,delegationEnabled:state.delegationEnabled,askBeforeWritesVerified:state.askBeforeWritesVerified,privateFilesVerified:state.privateFilesVerified,receiptReadVerified:state.receiptReadVerified,receiptUploadVerified:state.receiptUploadVerified,recurrenceVerified:state.recurrenceVerified,commentDeletionVerified:state.commentDeletionVerified}),request,receiptRequest:request,files:{loadUpload:async(a)=>{assert.equal(a.owner,'fixture-owner');assert.equal(a.account,'1');assert.equal(a.expenseId,'201');assert.equal(a.fileId,'fixture_file_id_001');return new Uint8Array(uploadBytes);},deliver:async(a)=>{assert.equal(a.owner,'fixture-owner');assert.equal(a.account,'1');delivered.push({filename:a.filename,mimeType:a.mimeType,bytes:new Uint8Array(a.bytes)});return {fileId:'fixture_delivery_001'};}}};
  await migrateSite(b);await migrateSite(b);
  const tools=createSiteTools(b);
  const call=async(name:string,args:unknown={})=>await tools[name].invoke(args) as any;
  const enable=()=>{state.readsEnabled=true;state.writesEnabled=true;state.delegationEnabled=true;state.askBeforeWritesVerified=true;};
  return {db,state,b,tools,call,enable,rows,comments,stored,delivered,setUpload:(bytes:Uint8Array)=>{uploadBytes=bytes;}};
}
test('v20 fresh install defaults controlled by trusted owner; no provider dispatch until enabled',async()=>{
  const f=await setup();try{
    const info=await f.call('get_expense_mcp_info');assert.equal(info.version,'25.0-beta.1');assert.equal(info.quota.used,0);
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
    assert.ok((await f.call('preview_live_expense_create',{...draft,notes:'[expense-mcp:forged]'})).error);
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

function addMetadataFixture(f:Awaited<ReturnType<typeof setup>>){
  const marker='[expense-mcp:00000000-0000-4000-8000-000000000001:0]';
  f.rows.push({id:201,cost:'12.34',description:'Fictional trip',date:'2025-01-01T12:00:00Z',currency_code:'USD',group_id:0,details:'Original note\n'+marker,deleted_at:null,payment:false,receipt:null,updated_at:'2025-01-02T10:00:00Z',category:{id:12,name:'Train'},users:[{user_id:1,paid_share:'12.34',owed_share:'6.17'},{user_id:2,paid_share:'0.00',owed_share:'6.17'}]});
  f.comments.push({id:250,relation_id:201,relation_type:'ExpenseComment',comment_type:'System',content:'Fixture changed amount',created_at:'2025-01-02T10:00:00Z',deleted_at:null,user:{id:2,first_name:'Fixture',email:'private@example.invalid'}});
  return marker;
}
test('v22 balance, activity, category, notes and history reads stay bounded and minimized',async()=>{
  const f=await setup();try{
    addMetadataFixture(f);f.enable();
    const friends=await f.call('get_friend_balances',{friendId:'2'});
    assert.deepEqual(friends.items[0].balances,[{currency:'USD',amount:'-4.00'},{currency:'EUR',amount:'2.00'}]);
    assert.equal(friends.items[0].groups[0].groupId,'5');assert.ok(!JSON.stringify(friends).includes('example.invalid'));
    const group=await f.call('get_group_balances',{groupId:'5'});assert.equal(group.members[0].balances[0].amount,'-4.00');assert.deepEqual(group.simplifiedDebts,[{from:'1',to:'2',currency:'USD',amount:'4.00'}]);
    const activity=await f.call('get_recent_activity',{updatedAfter:new Date(Date.now()-3600000).toISOString()});
    assert.equal(activity.items[0].event,'expense_updated');assert.equal(activity.items[0].content,'Fixture edited\nan expense');assert.equal(activity.complete,false);assert.ok(!JSON.stringify(activity).includes('private-url'));
    const categories=await f.call('list_categories');assert.deepEqual(categories.categories[0].subcategories,[{id:'11',name:'Bus'},{id:'12',name:'Train'}]);
    const expense=await f.call('get_expense',{id:'201',includeDetails:true});assert.equal(expense.notes,'Original note');assert.equal(expense.category.id,'12');assert.ok(!JSON.stringify(expense).includes('[expense-mcp:'));
    const search=await f.call('search_expenses',{datedAfter:'2025-01-01T00:00:00Z',datedBefore:'2025-01-02T00:00:00Z',categoryId:'12',includeDetails:true});assert.equal(search.expenses.length,1);
    const history=await f.call('get_expense_history',{expenseId:'201'});assert.equal(history.items[0].type,'System');assert.ok(!JSON.stringify(history).includes('example.invalid'));
    assert.equal(f.state.posts+f.state.commentPosts+f.state.updatePosts,0);
    f.state.owner='wrong';assert.ok((await f.call('get_friend_balances',{})).error);
  }finally{f.db.sqlite.close();}
});
test('v22 metadata updates require exact plan and preserve original note and marker',async()=>{
  const f=await setup();try{
    const marker=addMetadataFixture(f);f.enable();
    assert.ok((await f.call('preview_live_expense_update',{expenseId:'201',categoryId:'10'})).error);
    const p=await f.call('preview_live_expense_update',{expenseId:'201',categoryId:'11',appendNote:'Fictional breakdown'});
    assert.ok(p.operationId);assert.equal(p.plan.after.notes,'Original note\nFictional breakdown');assert.equal(p.plan.after.categoryId,'11');assert.ok(!JSON.stringify(p.plan).includes(marker));
    const changed=structuredClone(p.plan);changed.patch.appendNote='changed';
    assert.ok((await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:changed})).error);
    assert.equal(f.state.updatePosts,0);
    const result=await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan});
    assert.equal(result.verified,true);assert.equal(f.state.updatePosts,1);
    assert.equal(f.rows[0].details,'Original note\n'+marker+'\nFictional breakdown');assert.equal((f.rows[0].category as any).id,11);
    assert.ok((await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan})).error);assert.equal(f.state.updatePosts,1);
    assert.ok((await f.call('preview_live_expense_update',{expenseId:'201',appendNote:marker})).error);
  }finally{f.db.sqlite.close();}
});
test('v22 comments are staged, confirmed, read back by exact ID and never replayed',async()=>{
  const f=await setup();try{
    addMetadataFixture(f);f.enable();
    const p=await f.call('preview_expense_comment',{expenseId:'201',content:'Fictional receipt explanation'});
    assert.ok(p.operationId);assert.equal(f.state.commentPosts,0);
    f.state.askBeforeWritesVerified=false;
    assert.ok((await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan})).error);
    f.state.askBeforeWritesVerified=true;
    const result=await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan});
    assert.equal(result.verified,true);assert.equal(result.items[0].commentReceipt.id,'301');assert.equal(result.items[0].receipt,undefined);
    assert.equal((await f.call('get_bookkeeping_status',{operationId:p.operationId})).items[0].commentReceipt.content,'Fictional receipt explanation');
    assert.equal((await f.call('get_expense_comments',{expenseId:'201'})).items.length,2);
    assert.equal((await f.call('get_expense_history',{expenseId:'201'})).items.length,1);
    const duplicate=await f.call('preview_expense_comment',{expenseId:'201',content:'Fictional receipt explanation'});
    assert.equal((await f.call('execute_bookkeeping',{operationId:duplicate.operationId,expectedPlan:duplicate.plan})).state,'blocked');
    assert.equal(f.state.commentPosts,1);
  }finally{f.db.sqlite.close();}
});
test('v22 uncertain comment with known ID reconciles only by verified read-back',async()=>{
  const f=await setup();try{
    addMetadataFixture(f);f.enable();
    const p=await f.call('preview_expense_comment',{expenseId:'201',content:'Fictional note'});
    f.state.failCommentRead=true;
    const r=await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan});assert.equal(r.state,'unknown');assert.equal(f.state.commentPosts,1);
    f.state.failCommentRead=false;
    assert.ok((await f.call('reconcile_bookkeeping_outcome',{operationId:p.operationId,observedRemoteId:'999'})).error);
    assert.equal((await f.call('reconcile_bookkeeping_outcome',{operationId:p.operationId,observedRemoteId:'301'})).state,'verified');
    assert.equal(f.state.commentPosts,1);
  }finally{f.db.sqlite.close();}
});
test('v22 lost comment response without persisted ID stays locked',async()=>{
  const f=await setup();try{
    addMetadataFixture(f);f.enable();
    const p=await f.call('preview_expense_comment',{expenseId:'201',content:'Fictional note'});
    f.state.loseCommentResponse=true;
    const r=await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan});assert.equal(r.state,'unknown');assert.equal(f.state.commentPosts,1);
    assert.ok((await f.call('reconcile_bookkeeping_outcome',{operationId:p.operationId,observedRemoteId:'301'})).error);
    const q=await f.call('preview_live_expense_update',{expenseId:'201',appendNote:'Other'});
    assert.ok((await f.call('execute_bookkeeping',{operationId:q.operationId,expectedPlan:q.plan})).error);
    assert.equal(f.state.commentPosts,1);assert.equal(f.state.updatePosts,0);
  }finally{f.db.sqlite.close();}
});

test('v22 optional category and note in creation are reviewed and verified',async()=>{
  const f=await setup();try{
    f.enable();
    assert.ok((await f.call('preview_live_expense_create',{...draft,categoryId:'10'})).error);
    const p=await f.call('preview_live_expense_create',{...draft,categoryId:'11',notes:'Fictional breakdown'});
    assert.ok(p.operationId);assert.equal(p.plan.draft.categoryId,'11');assert.equal(p.plan.draft.notes,'Fictional breakdown');
    const wrong=structuredClone(p.plan);wrong.draft.notes='different';
    assert.ok((await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:wrong})).error);
    const result=await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan});assert.equal(result.verified,true);assert.equal(f.state.posts,1);
    const detail=await f.call('get_expense',{id:'101',includeDetails:true});assert.equal(detail.notes,'Fictional breakdown');assert.equal(detail.category.id,'11');
  }finally{f.db.sqlite.close();}
});

test('v23 group, date, currency and participants change through exact approved plan',async()=>{
  const f=await setup();try{
    const marker=addMetadataFixture(f);f.enable();
    assert.ok((await f.call('preview_live_expense_update',{expenseId:'201',currency:'EUR'})).error);
    assert.ok((await f.call('preview_live_expense_update',{expenseId:'201',groupId:'5'})).error);
    assert.ok((await f.call('preview_live_expense_update',{expenseId:'201',date:'2099-01-01T00:00:00Z'})).error);
    const shares=[{userId:'1',paid:'15.00',owed:'7.00'},{userId:'3',paid:'0.00',owed:'8.00'}];
    const args={expenseId:'201',groupId:'5',currency:'EUR',date:'2025-01-02T12:00:00Z',amount:'15.00',shares};
    assert.ok((await f.call('preview_live_expense_update',{...args,currency:'GBP'})).error);
    assert.ok((await f.call('preview_live_expense_update',{...args,shares:[{userId:'2',paid:'15.00',owed:'15.00'}]})).error);
    assert.ok((await f.call('preview_live_expense_update',{...args,shares:[shares[0],{...shares[1],userId:'99'}]})).error);
    const p=await f.call('preview_live_expense_update',args);
    assert.ok(p.operationId);assert.equal(p.plan.before.groupId,'0');assert.equal(p.plan.after.groupId,'5');assert.equal(p.plan.after.currency,'EUR');assert.equal(p.plan.after.date,'2025-01-02T12:00:00.000Z');assert.deepEqual(p.plan.after.shares,shares);
    assert.equal(p.plan.before.categoryId,'12');assert.equal(f.state.updatePosts,0);
    const changed=structuredClone(p.plan);changed.patch.groupId='0';
    assert.ok((await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:changed})).error);
    const result=await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan});
    assert.equal(result.verified,true);assert.equal(f.state.updatePosts,1);
    assert.equal(f.rows[0].details,'Original note\n'+marker);assert.equal(f.rows[0].group_id,5);assert.equal(f.rows[0].currency_code,'EUR');assert.equal((f.rows[0].users as any[])[1].user_id,3);
    assert.equal((f.rows[0].category as any).id,12);
  }finally{f.db.sqlite.close();}
});
test('v23 structural change is blocked if destination has an ambiguous duplicate',async()=>{
  const f=await setup();try{
    addMetadataFixture(f);f.enable();
    const shares=[{userId:'1',paid:'12.34',owed:'6.17'},{userId:'2',paid:'0.00',owed:'6.17'}];
    const p=await f.call('preview_live_expense_update',{expenseId:'201',groupId:'5',amount:'12.34',shares});
    assert.ok(p.operationId);
    f.rows.push({...structuredClone(f.rows[0]),id:202,group_id:5,details:'Manual fixture'});
    const res=await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan});
    assert.equal(res.state,'blocked');assert.equal(f.state.updatePosts,0);
  }finally{f.db.sqlite.close();}
});
test('v23 search by friend and settlement history remain read-only and exclude unrelated expenses',async()=>{
  const f=await setup();try{
    addMetadataFixture(f);f.enable();
    f.rows.push({...structuredClone(f.rows[0]),id:202,description:'Fictional settlement',payment:true,transaction_confirmed:false,repayments:[{from:1,to:2,amount:'12.34'}]});
    f.rows.push({...structuredClone(f.rows[0]),id:203,users:[{user_id:1,paid_share:'12.34',owed_share:'6.17'},{user_id:3,paid_share:'0.00',owed_share:'6.17'}]});
    const q={friendId:'2',datedAfter:'2025-01-01T00:00:00Z',datedBefore:'2025-01-02T00:00:00Z'};
    const search=await f.call('search_expenses',q);assert.deepEqual(search.expenses.map((e:any)=>e.id),['201']);
    const history=await f.call('get_settlement_history',q);
    assert.deepEqual(history.expenses.map((e:any)=>e.id),['202']);assert.equal(history.expenses[0].transactionConfirmed,false);assert.deepEqual(history.expenses[0].repayments,[{from:'1',to:'2',amount:'12.34'}]);assert.equal(f.state.posts+f.state.updatePosts,0);
    assert.ok((await f.call('preview_live_expense_update',{expenseId:'202',description:'Forbidden'})).error);
  }finally{f.db.sqlite.close();}
});
test('v23 reports keep currencies and personal share separate, exclude settlements and signal incomplete coverage',async()=>{
  const f=await setup();try{
    addMetadataFixture(f);f.enable();
    f.rows.push({...structuredClone(f.rows[0]),id:202,group_id:5,currency_code:'EUR'});
    f.rows.push({...structuredClone(f.rows[0]),id:203,payment:true});
    const q={datedAfter:'2025-01-01T00:00:00Z',datedBefore:'2025-01-02T00:00:00Z'};
    const report=await f.call('get_spending_report',q);assert.equal(report.complete,true);assert.equal(report.matched,2);assert.equal(report.excludedSettlements,1);
    assert.deepEqual(report.totals.currencies.map((c:any)=>[c.currency,c.totalExpenseCost,c.ownerOwed,c.ownerPaid]),[['USD','12.34','6.17','12.34'],['EUR','12.34','6.17','12.34']]);
    const group=await f.call('get_group_expense_summary',{...q,groupId:'5'});assert.equal(group.matched,1);assert.equal(group.totals.categories[0].categoryId,'12');
    for(let i=0;i<100;i++)f.rows.push({...structuredClone(f.rows[0]),id:400+i});
    const partial=await f.call('get_spending_report',{...q,maxPages:1});assert.equal(partial.complete,false);assert.equal(partial.scanned,100);assert.equal(f.state.posts+f.state.updatePosts,0);
  }finally{f.db.sqlite.close();}
});
test('v23 receipt verification and itemized split work without API calls',async()=>{
  const f=await setup();try{
    const before=f.state.requests;
    const review=await f.call('review_receipt_items',{currency:'USD',total:'10.01',lines:[{label:'Item',amount:'10.00'}]});
    assert.equal(review.balanced,false);assert.equal(review.difference,'0.01');
    const args={currency:'USD',total:'10.01',lines:[{label:'Shared item',amount:'10.01',participants:['1','2']},{label:'Tax',amount:'1.00',participants:['1','2']},{label:'Discount',amount:'-1.00',allocations:[{userId:'2',amount:'-1.00'}]}],paidShares:[{userId:'1',amount:'10.01'}]};
    const split=await f.call('calculate_itemized_split',args);
    assert.deepEqual(split.shares,[{userId:'1',paid:'10.01',owed:'5.51'},{userId:'2',paid:'0.00',owed:'4.50'}]);assert.equal(split.approvalRequiredForWrite,true);
    assert.ok((await f.call('calculate_itemized_split',{...args,total:'10.02'})).error);
    assert.equal(f.state.requests,before);assert.equal(f.state.posts,0);
  }finally{f.db.sqlite.close();}
});

test('v24 modified and deleted expense reads filter by modification time and minimize actors',async()=>{
  const f=await setup();try{
    addMetadataFixture(f);f.enable();
    f.rows[0].updated_at='2025-02-01T12:00:00Z';f.rows[0].deleted_at='2025-02-01T12:00:00Z';f.rows[0].deleted_by={id:2,first_name:'Fixture',email:'private@example.invalid'};
    f.rows.push({...structuredClone(f.rows[0]),id:202,deleted_at:null,deleted_by:null,updated_at:'2025-02-02T10:00:00Z'});
    const q={updatedAfter:'2025-02-01T00:00:00Z',updatedBefore:'2025-02-03T00:00:00Z'};
    const all=await f.call('search_modified_expenses',q);assert.deepEqual(all.expenses.map((e:any)=>e.id),['201','202']);
    const deleted=await f.call('list_deleted_expenses',q);assert.equal(deleted.expenses.length,1);assert.equal(deleted.expenses[0].deletedBy.id,'2');assert.equal(deleted.expenses[0].deletedAt,'2025-02-01T12:00:00.000Z');assert.ok(!JSON.stringify(deleted).includes('private@example.invalid'));
    const receipt=await f.call('get_expense_receipt_status',{expenseId:'202'});assert.equal(receipt.hasReceipt,false);assert.equal(receipt.contentAvailable,false);
    assert.equal(f.state.posts+f.state.updatePosts+f.state.commentPosts,0);
  }finally{f.db.sqlite.close();}
});
test('v24 note replacement and clearing preserves markers and order references',async()=>{
  const f=await setup();try{
    const marker=addMetadataFixture(f);f.enable();
    f.rows[0].details='Original note\nOrder # fixture-123\n'+marker;
    assert.ok((await f.call('preview_live_expense_update',{expenseId:'201',replaceNote:''})).error);
    assert.ok((await f.call('preview_live_expense_update',{expenseId:'201',replaceNote:'Order # fixture-123',appendNote:'Other'})).error);
    const p=await f.call('preview_live_expense_update',{expenseId:'201',replaceNote:'Corrected note\nOrder # fixture-123'});
    assert.ok(p.operationId);assert.equal(p.plan.after.notes,'Corrected note\nOrder # fixture-123');assert.ok(!JSON.stringify(p.plan).includes(marker));
    const wrong=structuredClone(p.plan);wrong.patch.replaceNote='Changed';
    assert.ok((await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:wrong})).error);assert.equal(f.state.updatePosts,0);
    assert.equal((await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan})).verified,true);
    assert.equal(f.rows[0].details,'Corrected note\nOrder # fixture-123\n'+marker);
    f.rows[0].details='Other note\n'+marker;
    const q=await f.call('preview_live_expense_update',{expenseId:'201',replaceNote:''});
    assert.ok(q.operationId);assert.equal((await f.call('execute_bookkeeping',{operationId:q.operationId,expectedPlan:q.plan})).verified,true);assert.equal(f.rows[0].details,marker);
  }finally{f.db.sqlite.close();}
});
test('v24 own comment deletion requires exact approval and a tombstone read-back',async()=>{
  const f=await setup();try{
    addMetadataFixture(f);f.enable();
    assert.ok((await f.call('preview_delete_expense_comment',{expenseId:'201',commentId:'250'})).error);
    const post=await f.call('preview_expense_comment',{expenseId:'201',content:'Fictional comment'});
    assert.equal((await f.call('execute_bookkeeping',{operationId:post.operationId,expectedPlan:post.plan})).verified,true);
    assert.ok((await f.call('preview_delete_expense_comment',{expenseId:'201',commentId:'301'})).error);
    f.state.commentDeletionVerified=true;
    const p=await f.call('preview_delete_expense_comment',{expenseId:'201',commentId:'301'});
    assert.ok(p.operationId);assert.equal(p.plan.comment.content,'Fictional comment');assert.equal(f.state.commentPosts,1);
    const wrong=structuredClone(p.plan);wrong.comment.content='Changed';
    assert.ok((await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:wrong})).error);assert.equal(f.state.commentPosts,1);
    const result=await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan});assert.equal(result.verified,true);assert.ok(result.items[0].commentReceipt.deletedAt);assert.equal(f.state.commentPosts,2);
    assert.ok((await f.call('preview_delete_expense_comment',{expenseId:'201',commentId:'301'})).error);
    assert.equal((await f.call('get_expense_comments',{expenseId:'201'})).items.length,1);
    const evidence=await f.call('check_comment_deletion_evidence',{expenseId:'201',commentId:'301'});assert.equal(evidence.tombstoneObserved,true);assert.equal(evidence.writeCompatibilityVerified,false);
  }finally{f.db.sqlite.close();}
});

test('v25 private presets use revision CAS, scope and exact weighted rounding, never submit expenses',async()=>{
 const f=await setup();try{
  f.enable();const s=await f.call('list_expense_presets');
  const preset={name:'Fictional household',groupId:'0',currency:'USD',description:'Groceries',rules:[{userId:'1',weight:2},{userId:'2',weight:1}]};
  const saved=await f.call('save_expense_preset',{expectedRevision:s.revision,preset});
  assert.equal(saved.items.length,1);
  assert.ok((await f.call('save_expense_preset',{expectedRevision:s.revision,preset})).error);
  const q={name:preset.name,revision:saved.items[0].revision,amount:'10.00',paidShares:[{userId:'1',amount:'10.00'}],sourceRef:'gmail:fictional-preset',date:'2025-01-01T00:00:00Z'};
  const p=await f.call('apply_expense_preset',q);
  assert.deepEqual(p.draft.shares,[{userId:'1',paid:'10.00',owed:'6.67'},{userId:'2',paid:'0.00',owed:'3.33'}]);
  assert.ok((await f.call('apply_expense_preset',{...q,revision:s.revision})).error);
  f.state.owner='wrong';assert.ok((await f.call('list_expense_presets')).error);f.state.owner='fixture-owner';
  assert.equal(f.state.posts+f.state.updatePosts,0);
  assert.equal((await f.call('save_expense_preset',{expectedRevision:saved.revision,removeName:preset.name})).items.length,0);
 }finally{f.db.sqlite.close();}
});
test('v25 recurring configuration requires trusted gate and exact reviewed plan',async()=>{
 const f=await setup();try{
  addMetadataFixture(f);f.enable();Object.assign(f.rows[0],{repeat_interval:'never',repeats:false,next_repeat:null,expense_bundle_id:null});
  assert.equal((await f.call('get_recurring_expense_settings',{expenseId:'201'})).repeatInterval,'never');
  assert.ok((await f.call('preview_recurring_expense_change',{expenseId:'201',repeatInterval:'monthly'})).error);
  f.state.recurrenceVerified=true;
  const p=await f.call('preview_recurring_expense_change',{expenseId:'201',repeatInterval:'monthly'});assert.ok(p.operationId);
  assert.equal((await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan})).verified,true);
  assert.equal((await f.call('get_recurring_expense_settings',{expenseId:'201'})).repeatInterval,'monthly');
  assert.ok((await f.call('preview_live_expense_update',{expenseId:'201',description:'Do not implicitly change series'})).error);
  const stop=await f.call('preview_recurring_expense_change',{expenseId:'201',repeatInterval:'never'});assert.ok(stop.operationId);
  assert.equal((await f.call('execute_bookkeeping',{operationId:stop.operationId,expectedPlan:stop.plan})).verified,true);
  assert.equal((await f.call('get_recurring_expense_settings',{expenseId:'201'})).repeats,false);
  const c=await f.call('preview_live_expense_create',{...draft,repeatInterval:'weekly'});assert.ok(c.operationId);
  f.state.recurrenceVerified=false;assert.equal((await f.call('execute_bookkeeping',{operationId:c.operationId,expectedPlan:c.plan})).state,'blocked');assert.equal(f.state.posts,0);
  f.state.recurrenceVerified=true;const next=await f.call('preview_live_expense_create',{...draft,repeatInterval:'weekly'});assert.ok(next.operationId);assert.equal((await f.call('execute_bookkeeping',{operationId:next.operationId,expectedPlan:next.plan})).verified,true);
 }finally{f.db.sqlite.close();}
});
test('v25 receipt upload and replacement bind selected bytes and private delivery',async()=>{
 const f=await setup();try{
  addMetadataFixture(f);f.enable();const args={expenseId:'201',fileId:'fixture_file_id_001'};
  assert.ok((await f.call('preview_attach_expense_receipt',args)).error);
  f.state.privateFilesVerified=f.state.receiptReadVerified=f.state.receiptUploadVerified=true;
  const p=await f.call('preview_attach_expense_receipt',args);assert.ok(p.operationId);assert.equal(p.plan.previousSha256,null);
  f.setUpload(new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0,0,0,0,0,2]));
  assert.equal((await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan})).state,'blocked');assert.equal(f.state.updatePosts,0);
  const q=await f.call('preview_attach_expense_receipt',args);assert.ok(q.operationId);
  const result=await f.call('execute_bookkeeping',{operationId:q.operationId,expectedPlan:q.plan});assert.equal(result.verified,true);assert.equal(result.items[0].attachmentReceipt.sha256,q.plan.image.sha256);
  const image=await f.call('retrieve_expense_receipt',{expenseId:'201'});assert.equal(image.fileId,'fixture_delivery_001');assert.equal(image.meta.sha256,q.plan.image.sha256);assert.ok(!JSON.stringify(image).includes('amazonaws'));
  f.setUpload(new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0,0,0,0,0,3]));
  const replace=await f.call('preview_attach_expense_receipt',args);assert.equal(replace.plan.previousSha256,q.plan.image.sha256);
  assert.equal((await f.call('execute_bookkeeping',{operationId:replace.operationId,expectedPlan:replace.plan})).verified,true);
  assert.equal(f.state.updatePosts,2);
  f.rows[0].receipt={original:'https://example.invalid/uploads/expense/receipt/201/fixture.png'};
  assert.ok((await f.call('retrieve_expense_receipt',{expenseId:'201'})).error);
 }finally{f.db.sqlite.close();}
});
test('v25 historical periods and private CSV/XLSX export exclude settlements and refuse incomplete scopes',async()=>{
 const f=await setup();try{
  addMetadataFixture(f);f.enable();f.state.privateFilesVerified=true;f.rows[0].description='=HYPERLINK("fixture")';
  f.rows.push({...structuredClone(f.rows[0]),id:202,date:'2025-02-01T12:00:00Z',payment:false});
  const jan={label:'Jan',datedAfter:'2025-01-01T00:00:00Z',datedBefore:'2025-01-31T23:59:59Z'},feb={label:'Feb',datedAfter:'2025-02-01T00:00:00Z',datedBefore:'2025-02-28T23:59:59Z'};
  const report=await f.call('get_spending_trends',{periods:[jan,feb]});assert.equal(report.complete,true);assert.deepEqual(report.series[0].points.map((p:any)=>p.ownerOwed),['6.17','6.17']);assert.equal(report.comparisons[0].ownerShareChange,'0.00');
  assert.ok((await f.call('get_spending_trends',{periods:[jan,jan]})).error);
  const {label,...q}=jan;const csv=await f.call('export_expenses',{...q,format:'csv'});assert.equal(csv.rows,1);assert.ok(new TextDecoder().decode(f.delivered[0].bytes).includes("'=HYPERLINK"));
  assert.equal((await f.call('export_expenses',{...q,format:'xlsx'})).filename,'expenses.xlsx');
  assert.deepEqual([...f.delivered[1].bytes.slice(0,4)],[80,75,3,4]);const workbook=new TextDecoder().decode(f.delivered[1].bytes);assert.ok(workbook.includes('<c r="G2" t="n"><v>12.34</v></c>'));assert.ok(workbook.includes('=HYPERLINK'));assert.ok(!workbook.includes('<f>'));
  for(let i=0;i<100;i++)f.rows.push({...structuredClone(f.rows[0]),id:500+i});
  assert.ok((await f.call('export_expenses',{...q,format:'csv',maxPages:1})).error);assert.equal(f.delivered.length,2);
 }finally{f.db.sqlite.close();}
});

test('v25 unverified receipt read-back retains account lock and reconciles without another write',async()=>{
 const f=await setup();try{
  addMetadataFixture(f);f.enable();
  f.state.privateFilesVerified=f.state.receiptReadVerified=f.state.receiptUploadVerified=true;
  const args={expenseId:'201',fileId:'fixture_file_id_001'};
  const p=await f.call('preview_attach_expense_receipt',args);assert.ok(p.operationId);
  f.state.failReceiptRead=true;
  const r=await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan});assert.equal(r.state,'unknown');assert.equal(f.state.updatePosts,1);
  assert.ok((await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan})).error);
  const q=await f.call('preview_live_expense_update',{expenseId:'201',description:'Other change'});assert.ok(q.operationId);
  assert.ok((await f.call('execute_bookkeeping',{operationId:q.operationId,expectedPlan:q.plan})).error);
  f.state.failReceiptRead=false;f.state.receiptUploadVerified=false;
  const recovered=await f.call('reconcile_bookkeeping_outcome',{operationId:p.operationId,observedRemoteId:'201'});assert.equal(recovered.state,'verified');assert.equal(recovered.items[0].attachmentReceipt.sha256,p.plan.image.sha256);assert.equal(f.state.updatePosts,1);
 }finally{f.db.sqlite.close();}
});

test('v25 receipt replacement blocks if the existing receipt changed after approval preview',async()=>{
 const f=await setup();try{
  addMetadataFixture(f);f.enable();
  f.state.privateFilesVerified=f.state.receiptReadVerified=f.state.receiptUploadVerified=true;
  f.rows[0].receipt={original:'https://splitwise.s3.amazonaws.com/uploads/expense/receipt/201/fixture.png'};
  const original=new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0,0,0,0,0,10]);
  f.stored.set('201',original);
  const p=await f.call('preview_attach_expense_receipt',{expenseId:'201',fileId:'fixture_file_id_001'});
  assert.ok(p.operationId);assert.ok(p.plan.previousSha256);
  assert.notEqual(p.plan.previousSha256,p.plan.image.sha256);
  // Simulate an external replacement without changing the expense revision.
  const external=new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0,0,0,0,0,11]);
  f.stored.set('201',external);
  const result=await f.call('execute_bookkeeping',{operationId:p.operationId,expectedPlan:p.plan});
  assert.equal(result.state,'blocked');assert.equal(result.verified,false);
  assert.equal(f.state.updatePosts,0);assert.deepEqual(f.stored.get('201'),external);
  const status=await f.call('get_bookkeeping_status',{operationId:p.operationId});
  assert.equal(status.state,'blocked');assert.equal(status.items[0].attachmentReceipt,undefined);
 }finally{f.db.sqlite.close();}
});
