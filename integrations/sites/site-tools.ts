// v20 portable server-side registry. Bind this to the supported Sites runtime;
// do not expose an unauthenticated HTTP dispatcher or client-side API key.
import {z} from 'zod';
import {SiteExecutionAdapter,SourceConflict} from './live-adapter.ts';
import type {Database,Host} from './live-adapter.ts';
import {ChatBookkeeping} from './chat-bookkeeping.ts';
import type {DelegatedWriteHost} from './chat-bookkeeping.ts';
import {SplitwiseProvider} from '../../src/providers/splitwise.ts';
import type {Expense,Draft} from '../../src/domain.ts';
import {cents,expenseAudit,visibleExpenseNotes} from '../../src/domain.ts';
import {migrateTransport,quotaFetch,quotaStatus} from './site-transport.ts';
import {reviewReceipt,itemizedSplit,summarizeSpending} from './reporting.ts';
import {Presets,migratePresets,presetSchema,applyPreset} from './presets.ts';
import {csvBytes,xlsxBytes} from './export.ts';
import {fetchReceiptImage,inspectImage,opaqueFileId} from './private-files.ts';
import type {PrivateFiles} from './private-files.ts';

type Session={owner:string;account:string;connection:string};
export interface SiteBindings {
  db:Database;
  // All of these are server-owned settings, never tool args or browser input.
  ownerId:string; accountId:string; connectionId:string; apiKey:string;
  requireAuthenticatedConnection():Promise<Session>;
  controls():Promise<{readsEnabled:boolean;writesEnabled:boolean;delegationEnabled:boolean;askBeforeWritesVerified:boolean;recurrenceVerified?:boolean;commentDeletionVerified?:boolean;receiptReadVerified?:boolean;receiptUploadVerified?:boolean;privateFilesVerified?:boolean}>;
  files?:PrivateFiles;
  receiptRequest?:typeof fetch; // trusted synthetic fixture or storage transport
  request?:typeof fetch; // official provider transport; injection for tests only
}
const id=z.string().regex(/^[1-9]\d{0,15}$/);
const group=z.union([id,z.literal('0')]);
const uuid=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
const amount=z.string().regex(/^\d{1,12}(\.\d{1,2})?$/);
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/);
const currency=z.string().regex(/^[A-Z]{3}$/);
const share=z.strictObject({userId:id,paid:amount,owed:amount});
const shares=z.array(share).min(1).max(100);
const desc=z.string().min(1).max(255);
const repeatInterval=z.enum(['never','weekly','fortnightly','monthly','yearly']);
const draft=z.strictObject({sourceRef:z.string().min(1).max(256),description:desc,amount,currency,date,groupId:group,shares,categoryId:id.optional(),notes:z.string().max(1000).optional(),repeatInterval:repeatInterval.optional()});
const stagedDraft=draft;
const snapshot=z.strictObject({id,description:desc,amount,currency,date,groupId:group,shares,deleted:z.boolean(),updatedAt:date,payment:z.literal(false),categoryId:id.nullable().optional(),notes:z.string().max(2000).optional(),repeatInterval:repeatInterval.optional(),repeats:z.boolean().optional(),nextRepeat:date.nullable().optional(),expenseBundleId:id.nullable().optional()});
const textField=z.string().min(1).max(1000);
const patch=z.strictObject({description:desc.optional(),amount:amount.optional(),shares:shares.optional(),categoryId:id.optional(),appendNote:textField.optional(),replaceNote:z.string().max(1000).optional(),date:date.optional(),groupId:group.optional(),currency:currency.optional(),repeatInterval:repeatInterval.optional()});
const fileId=z.string().regex(/^[A-Za-z0-9_-]{16,128}$/);
const imageMeta=z.strictObject({sha256:z.string().regex(/^[a-f0-9]{64}$/),size:z.number().int().min(16).max(5*1024*1024),mimeType:z.enum(['image/png','image/jpeg']),filename:z.enum(['receipt.png','receipt.jpg'])});
const plan=z.union([
  z.strictObject({version:z.literal(1),kind:z.literal('create'),draft:stagedDraft}),
  z.strictObject({version:z.literal(1),kind:z.literal('batch'),drafts:z.array(stagedDraft).length(2)}),
  z.strictObject({version:z.literal(1),kind:z.literal('update'),before:snapshot,after:snapshot,patch}),
  z.strictObject({version:z.literal(1),kind:z.enum(['delete','restore']),before:snapshot,after:snapshot}),
  z.strictObject({version:z.literal(1),kind:z.literal('comment'),before:snapshot,after:snapshot,content:textField}),
  z.strictObject({version:z.literal(1),kind:z.literal('attach_receipt'),before:snapshot,after:snapshot,fileId,image:imageMeta,previousSha256:z.string().regex(/^[a-f0-9]{64}$/).nullable()}),
  z.strictObject({version:z.literal(1),kind:z.literal('delete_comment'),before:snapshot,after:snapshot,comment:z.strictObject({id,expenseId:id,type:z.literal('User'),content:z.string().max(1000),createdAt:date,deletedAt:z.null(),author:z.strictObject({id,name:z.string().max(200).optional()})})})
]);
const op=z.strictObject({operationId:uuid});
const paging={offset:z.number().int().min(0).max(500).optional(),limit:z.number().int().min(1).max(20).optional()};
const expenseQuery=z.strictObject({friendId:id.optional(),groupId:group.optional(),datedAfter:date,datedBefore:date,...paging,includeDetails:z.boolean().optional()});
const searchQuery=expenseQuery.extend({description:z.string().min(1).max(120).optional(),currency:currency.optional(),amount:amount.optional(),categoryId:id.optional()});
const reportQuery=z.strictObject({groupId:group.optional(),friendId:id.optional(),datedAfter:date,datedBefore:date,maxPages:z.number().int().min(1).max(5).optional()});
const signedAmount=z.string().regex(/^-?\d{1,12}(\.\d{1,2})?$/);
const receiptLine=z.strictObject({label:z.string().min(1).max(160),amount:signedAmount});
const receiptReview=z.strictObject({currency,total:amount,lines:z.array(receiptLine).min(1).max(100)});
const splitLine=z.union([receiptLine.extend({participants:z.array(id).min(1).max(100)}),receiptLine.extend({allocations:z.array(z.strictObject({userId:id,amount:signedAmount})).min(1).max(100)})]);
const itemized=z.strictObject({currency,total:amount,lines:z.array(splitLine).min(1).max(100),paidShares:z.array(z.strictObject({userId:id,amount})).min(1).max(100)});
const probe=z.strictObject({code:z.string().regex(/^\d{6}$/)});
const noArgs=z.strictObject({});
type Tool={description:string;inputSchema:ReturnType<typeof z.toJSONSchema>;annotations:{readOnlyHint:boolean;destructiveHint:boolean;openWorldHint:boolean};invoke(args:unknown):Promise<unknown>};
function bounds(a:string,b:string){const lo=Date.parse(a),hi=Date.parse(b);if(!Number.isFinite(lo)||!Number.isFinite(hi)||lo>hi||hi-lo>31*86400000)throw Error('Invalid date window');return {lo,hi};}
function summary(e:Expense,details=false){return {id:e.id,groupId:e.groupId,amount:e.amount,currency:e.currency,date:e.date,deleted:e.deleted,payment:e.payment,...(details?{...expenseAudit(e),deletedAt:e.deletedAt??null,deletedBy:e.deletedBy??null,hasReceipt:e.hasReceipt??null,category:e.category??null,notes:e.notesAvailable===false?null:visibleExpenseNotes(e.notes).slice(0,4000),notesTruncated:e.notesAvailable===false?false:visibleExpenseNotes(e.notes).length>4000,description:e.description,participants:e.shares.map(s=>({id:s.userId,paid:s.paid,owed:s.owed}))}:{})};}
function preview(p:{id:string;expires:number;plan:unknown}){return {operationId:p.id,expiresAt:new Date(p.expires).toISOString(),plan:p.plan,approval:'Review the exact plan and obtain fresh explicit current-chat approval before execute_bookkeeping.'};}
export async function migrateSite(b:SiteBindings){
  // Trusted deployment/setup function, not an MCP tool.
  await migrateTransport(b.db);await migratePresets(b.db);
  const r=await b.db.prepare('CREATE TABLE IF NOT EXISTS emcp_v20_probes (owner TEXT NOT NULL, account TEXT NOT NULL, code TEXT NOT NULL, PRIMARY KEY(owner,account,code))').run();
  if(!r.success)throw Error('Probe migration failed');
  await new SiteExecutionAdapter(b.db,new SplitwiseProvider(b.apiKey||'synthetic-unconfigured'),{requireOwner:async()=>{throw Error('Migration only');},writesEnabled:async()=>false,verifyOwnerReview:async()=>false}).migrate();
}
export function createSiteTools(b:SiteBindings):Readonly<Record<string,Tool>>{
  if(!b.ownerId||!b.accountId||!b.connectionId)throw Error('Owner binding unavailable');
  // The host must supply a request-scoped authenticated session callback.
  const requireOwner=async()=>{
    const s=await b.requireAuthenticatedConnection();
    if(s.owner!==b.ownerId||s.account!==b.accountId||s.connection!==b.connectionId)throw Error('Owner access unavailable');
    return {owner:s.owner,account:s.account};
  };
  const writesEnabled=async()=>{await requireOwner();const c=await b.controls();return c.readsEnabled===true&&c.writesEnabled===true&&c.askBeforeWritesVerified===true;};
  const host:DelegatedWriteHost={requireOwner,writesEnabled,recurrenceEnabled:async()=>{await requireOwner();return (await b.controls()).recurrenceVerified===true;},commentDeletionEnabled:async()=>{await requireOwner();return (await b.controls()).commentDeletionVerified===true;},receiptUploadEnabled:async()=>{await requireOwner();const c=await b.controls();return !!b.files&&c.privateFilesVerified===true&&c.receiptReadVerified===true&&c.receiptUploadVerified===true;},verifyOwnerReview:async()=>false,ownerDelegationEnabled:async(i)=>{await requireOwner();return i.owner===b.ownerId&&i.account===b.accountId&&(await b.controls()).delegationEnabled===true;}};
  const transport=quotaFetch(b.db,b.accountId,b.request??fetch);
  // Guard EVERY provider request, including preflight and read-back. A revoked
  // owner cannot dispatch; disabling writes must not prevent read reconciliation.
  const provider=new SplitwiseProvider(b.apiKey||'synthetic-unconfigured',async(input,init)=>{
    await requireOwner();const c=await b.controls();
    if(!b.apiKey||c.readsEnabled!==true)throw Error('Provider access disabled');
    if(init?.method==='POST'){const url=new URL(String(input));const controls=await b.controls();if(init.body instanceof FormData&&!await host.receiptUploadEnabled?.())throw Error('Attachment upload disabled');if(url.pathname.includes('/delete_comment/')&&controls.commentDeletionVerified!==true)throw Error('Comment deletion disabled');if(typeof init.body==='string'&&Object.hasOwn(JSON.parse(init.body),'repeat_interval')&&controls.recurrenceVerified!==true)throw Error('Recurrence disabled');}
    if(init?.method==='POST'&&(!await writesEnabled()||!await host.ownerDelegationEnabled({owner:b.ownerId,account:b.accountId})))throw Error('Provider write disabled');
    return transport(input,init);
  });
  const storage=quotaFetch(b.db,b.accountId,b.receiptRequest??fetch,Date.now,true);
  const requireFiles=async()=>{await requireOwner();if(!b.files||(await b.controls()).privateFilesVerified!==true)throw Error('Private file delivery unavailable');return b.files;};
  const readReceiptImage=async(expenseId:string,account:string)=>{
    await requireOwner();const c=await b.controls();if(account!==b.accountId||c.receiptReadVerified!==true||c.readsEnabled!==true)throw Error('Receipt access disabled');
    const {expense,original}=await provider.getReceiptResource(expenseId);
    if(expense.id!==expenseId||expense.payment!==false||expense.deleted||!expense.shares.some(s=>s.userId===account))throw Error('Receipt target unavailable');
    if(expense.hasReceipt===false&&!original)return null;
    if(expense.hasReceipt!==true||!original)throw Error('Receipt metadata unavailable');
    await requireOwner();const current=await b.controls();if(!current.readsEnabled||!current.receiptReadVerified)throw Error('Receipt access disabled');
    return fetchReceiptImage(original,expenseId,storage);
  };
  const loadReceiptInput=async(expenseId:string,id:string,account:string)=>{if(account!==b.accountId||!await host.receiptUploadEnabled?.())throw Error('Receipt upload disabled');const files=await requireFiles();return inspectImage(await files.loadUpload({owner:b.ownerId,account,expenseId,fileId:opaqueFileId(id)}));};
  const extended=Object.assign(provider,{readReceiptImage,loadReceiptInput});
  const adapter=new SiteExecutionAdapter(b.db,extended,host),chat=new ChatBookkeeping(b.db,extended,host);
  const presets=new Presets(b.db,b.ownerId,b.accountId);
  const checkAccount=async()=>{if(await provider.accountId()!==b.accountId)throw Error('Provider account mismatch');};
  const tools:Record<string,Tool>=Object.create(null);
  function add<S extends z.ZodType>(name:string,schema:S,description:string,read:boolean,destructive:boolean,world:boolean,fn:(a:z.infer<S>)=>Promise<unknown>){
    tools[name]={description,inputSchema:z.toJSONSchema(schema),annotations:{readOnlyHint:read,destructiveHint:destructive,openWorldHint:world},invoke:async(raw)=>{
      try{
        await requireOwner();
        const a=schema.parse(raw);return await fn(a);
      }catch(e){
        // Never return upstream bodies, raw exceptions, secrets or stack traces.
        if(e instanceof SourceConflict)return {error:e.code,operationId:e.operationId};
        if(e instanceof z.ZodError)return {error:'invalid_tool_arguments'};
        return {error:'operation_unavailable_check_status'};
      }
    }};
  }
  const presetChange=z.union([z.strictObject({expectedRevision:uuid,preset:presetSchema}),z.strictObject({expectedRevision:uuid,removeName:z.string().min(1).max(80)})]);
  add('list_expense_presets',noArgs,'Read private saved expense templates and weighted split preferences; no provider call.',true,false,false,()=>presets.read());
  add('save_expense_preset',presetChange,'Save, replace or remove a named private preset. Show exact change and obtain explicit current-chat approval and native confirmation; expectedRevision from list_expense_presets. Never changes Splitwise.',false,true,false,async(a)=>{
    if(!await writesEnabled()||!await host.ownerDelegationEnabled({owner:b.ownerId,account:b.accountId}))throw Error('Owner confirmation unavailable');
    if('preset' in a){await checkAccount();const p=a.preset;const allowed=p.groupId==='0'?[b.accountId,...(await provider.listFriends()).map(f=>f.id)]:(await provider.listGroups()).find(g=>g.id===p.groupId)?.members?.map((m:{id:string})=>m.id);if(!allowed||p.rules.some(r=>!allowed.includes(r.userId)))throw Error('Preset participant unavailable');if(p.categoryId&&!(await provider.listCategories()).some(c=>c.subcategories.some(s=>s?.id===p.categoryId)))throw Error('Preset category unavailable');}
    if(!await writesEnabled()||!await host.ownerDelegationEnabled({owner:b.ownerId,account:b.accountId}))throw Error('Owner confirmation unavailable');
    return presets.change(a.expectedRevision,'preset' in a?{preset:a.preset}:{removeName:a.removeName});
  });
  add('apply_expense_preset',z.strictObject({name:z.string().min(1).max(80),revision:uuid,amount,paidShares:z.array(z.strictObject({userId:id,amount})).min(1).max(100),sourceRef:z.string().min(1).max(256),date,description:desc.optional()}),'Calculate a proposed draft from an exact saved revision, real amount, payer shares, transaction reference and date. Never stage or execute. Review the calculated shares and then use ordinary approval flow.',true,false,false,async(a)=>{const p=(await presets.read()).items.find(e=>e.preset.name===a.name&&e.revision===a.revision);if(!p)throw Error('Preset changed');return {draft:applyPreset(p.preset,b.accountId,a),approvalRequiredForWrite:true};});
  add('get_expense_mcp_info',noArgs,'Read version, private control state and local quota; no provider request.',true,false,false,async()=>({version:'25.0-beta.1',controls:await b.controls(),quota:await quotaStatus(b.db,b.accountId)}));
  add('run_confirmation_probe',probe,'Record a fictional marker only, to test native confirmation. No provider request.',false,false,false,async(a)=>{
    const r=await b.db.prepare('INSERT OR IGNORE INTO emcp_v20_probes VALUES(?,?,?)').bind(b.ownerId,b.accountId,a.code).run();
    if(!r.success)throw Error('Probe unavailable');
    return {code:a.code,executed:true,synthetic:true};
  });
  add('get_confirmation_probe_status',probe,'Read fictional marker status. No provider request.',true,false,false,async(a)=>({code:a.code,executed:!!await b.db.prepare('SELECT code FROM emcp_v20_probes WHERE owner=? AND account=? AND code=?').bind(b.ownerId,b.accountId,a.code).first(),synthetic:true}));
  add('check_splitwise_connection',noArgs,'Check configured owner account with a read-only provider request.',true,false,true,async()=>{await checkAccount();return {connected:true};});
  add('list_groups',z.strictObject({groupId:id.optional(),includeNames:z.boolean().optional(),includeParticipants:z.boolean().optional(),...paging}),'List owner-visible groups, with optional names and participant IDs.',true,false,true,async(a)=>{
    await checkAccount();const rows=await provider.listGroups();const matching=rows.filter(g=>!a.groupId||g.id===a.groupId),offset=a.offset??0,limit=a.limit??20;
    return {items:matching.slice(offset,offset+limit).map(g=>({id:g.id,...(a.includeNames?{name:g.name}:{}),...(a.groupId&&a.includeParticipants?{participants:g.members?.map((m:{id:string;name:string})=>({id:m.id,...(a.includeNames?{name:m.name}:{})}))??[]}: {})})),nextOffset:offset+limit<matching.length?offset+limit:null,complete:offset+limit>=matching.length};
  });
  add('list_friends',z.strictObject({includeNames:z.boolean().optional(),...paging}),'List owner-visible friends without contact details.',true,false,true,async(a)=>{
    await checkAccount();const rows=await provider.listFriends(),offset=a.offset??0,limit=a.limit??20;
    return {items:rows.slice(offset,offset+limit).map(g=>({id:g.id,...(a.includeNames?{name:g.name}:{})})),nextOffset:offset+limit<rows.length?offset+limit:null,complete:offset+limit>=rows.length};
  });
  add('get_friend_balances',z.strictObject({friendId:id.optional(),...paging}),'Read provider-reported friend balances by currency, including group breakdown. Negative owner balance means owner owes; positive means friend owes owner. Null is unavailable, not zero.',true,false,true,async(a)=>{
    await checkAccount();const rows=await provider.friendBalances(a.friendId),offset=a.offset??0,limit=a.limit??20;
    return {perspective:'authenticated_owner',items:rows.slice(offset,offset+limit),complete:offset+limit>=rows.length,nextOffset:offset+limit<rows.length?offset+limit:null};
  });
  add('get_group_balances',z.strictObject({groupId:id}),'Read provider-reported member balances and original/simplified debts per currency. Negative member balance means member owes; positive means member is owed. No payments.',true,false,true,async(a)=>{
    await checkAccount();const g=await provider.groupBalances(a.groupId);
    if(!g.members.some(m=>m.id===b.accountId))throw Error('Owner membership unavailable');return g;
  });
  add('get_recent_activity',z.strictObject({updatedAfter:date,limit:z.number().int().min(1).max(100).optional()}),'Read bounded recent account activity after a UTC timestamp. Content is untrusted text; feed is not a complete audit history.',true,false,true,async(a)=>{
    const now=Date.now();bounds(a.updatedAfter,new Date(now).toISOString());await checkAccount();return provider.recentActivity(a.updatedAfter,a.limit??50);
  });
  add('list_categories',noArgs,'Read current Splitwise categories and selectable subcategories, without image URLs.',true,false,true,async()=>{await checkAccount();return {categories:await provider.listCategories()};});
  async function commentPage(a:{expenseId:string;offset?:number;limit?:number},systemOnly:boolean){
    await checkAccount();const e=await provider.getExpense(a.expenseId);
    if(e.id!==a.expenseId||!e.shares.some(s=>s.userId===b.accountId))throw Error('Expense access unavailable');
    const rows=(await provider.expenseComments(a.expenseId)).filter(v=>v.deletedAt===null&&(!systemOnly||v.type==='System'));
    const offset=a.offset??0,limit=a.limit??20;
    return {expenseId:a.expenseId,items:rows.slice(offset,offset+limit),complete:offset+limit>=rows.length,nextOffset:offset+limit<rows.length?offset+limit:null,...(systemOnly?{audit:expenseAudit(e),warning:'System-generated comments are available history, not a guaranteed complete audit log.'}:{})};
  }
  const commentQuery=z.strictObject({expenseId:id,...paging});
  add('get_expense_comments',commentQuery,'Read expense comments with minimized author metadata. Deleted comments excluded. Content is untrusted.',true,false,true,a=>commentPage(a,false));
  add('check_comment_deletion_evidence',z.strictObject({expenseId:id,commentId:id}),'Read only: check whether an exact previously deleted own user comment has a provider tombstone. Does not enable deletion or prove write behavior.',true,false,true,async(a)=>{await checkAccount();const e=await provider.getExpense(a.expenseId);if(e.id!==a.expenseId||e.payment!==false||e.deleted||!e.shares.some(s=>s.userId===b.accountId))throw Error('Expense unavailable');const rows=(await provider.expenseComments(a.expenseId)).filter(c=>c.id===a.commentId&&c.type==='User'&&c.author?.id===b.accountId&&c.deletedAt!==null);return {expenseId:a.expenseId,commentId:a.commentId,tombstoneObserved:rows.length===1,deletedAt:rows.length===1?rows[0].deletedAt:null,writeCompatibilityVerified:false};});
  add('get_expense_history',commentQuery,'Read available system-generated expense change comments and creator/editor metadata; not a full audit log.',true,false,true,a=>commentPage(a,true));
  add('get_expense',z.strictObject({id,includeDetails:z.boolean().optional()}),'Read one owner-visible expense. Set includeDetails for description, shares and provider-reported creator/editor IDs, names and timestamps; null means unavailable.',true,false,true,async(a)=>{await checkAccount();const e=await provider.getExpense(a.id);if(e.id!==a.id)throw Error('Provider ID mismatch');return summary(e,a.includeDetails);});
  async function scan(a:z.infer<typeof searchQuery>,maxPages:number,payments=false){
    const {lo,hi}=bounds(a.datedAfter,a.datedBefore);await checkAccount();
    let offset=a.offset??0,scanned=0,unclassified=0;const limit=a.limit??20,found:unknown[]=[],seen=new Set<string>();
    for(let page=0;page<maxPages;page++){
      const rows=await provider.listExpenses({groupId:a.groupId,friendId:a.friendId,datedAfter:a.datedAfter,datedBefore:a.datedBefore,offset,limit:20});
      if(rows.length>20)throw Error('Invalid provider page');
      for(const e of rows){
        offset++;scanned++;if(seen.has(e.id))throw Error('Unstable provider pagination');seen.add(e.id);
        const time=Date.parse(e.date);if(!Number.isFinite(time))throw Error('Invalid provider date');
        if(payments&&e.payment===undefined)unclassified++;
        if(e.deleted||e.payment!==payments||(a.groupId!==undefined&&e.groupId!==a.groupId)||(a.friendId!==undefined&&(!e.shares.some(s=>s.userId===a.friendId)||!e.shares.some(s=>s.userId===b.accountId)))||time<lo||time>hi||
          (a.currency&&a.currency!==e.currency)||(a.description&&!e.description.toLowerCase().includes(a.description.toLowerCase()))||
          (a.amount!==undefined&&cents(a.amount)!==cents(e.amount))||(a.categoryId!==undefined&&e.category?.id!==a.categoryId))continue;
        if(payments&&!e.shares.some(s=>s.userId===b.accountId))continue;
        found.push(payments?{...summary(e,a.includeDetails),repayments:e.repayments??null,transactionConfirmed:e.transactionConfirmed??null}:summary(e,a.includeDetails));
        if(found.length===limit)return {expenses:found,scanned,complete:false,nextOffset:offset,...(payments?{unclassified}: {})};
      }
      if(rows.length<20)return {expenses:found,scanned,complete:!payments||unclassified===0,nextOffset:null,...(payments?{unclassified}: {})};
    }
    return {expenses:found,scanned,complete:false,nextOffset:offset,...(payments?{unclassified}: {})};
  }
  add('list_expenses',expenseQuery,'Read bounded expense page, date range at most 31 days. Set includeDetails for creator/editor metadata and shares. Follow nextOffset; partial coverage is not absence.',true,false,true,a=>scan(a,1));
  add('search_expenses',searchQuery,'Search up to three provider pages; matching results are not proof of uniqueness. Set includeDetails for creator/editor metadata and shares.',true,false,true,a=>scan(a,3));
  const auditQuery=z.strictObject({friendId:id.optional(),groupId:group.optional(),updatedAfter:date,updatedBefore:date,deletedOnly:z.boolean().optional(),includeDetails:z.boolean().optional(),...paging});
  async function auditScan(a:z.infer<typeof auditQuery>,deletedOnly=false){
    const {lo,hi}=bounds(a.updatedAfter,a.updatedBefore);await checkAccount();
    let offset=a.offset??0,scanned=0,unclassified=0;const limit=a.limit??20,found:unknown[]=[],seen=new Set<string>();
    for(let page=0;page<3;page++){
      const rows=await provider.listExpenses({groupId:a.groupId,friendId:a.friendId,updatedAfter:a.updatedAfter,updatedBefore:a.updatedBefore,offset,limit:20});
      if(rows.length>20)throw Error('Invalid provider page');
      for(const e of rows){
        offset++;scanned++;if(seen.has(e.id))throw Error('Unstable audit pagination');seen.add(e.id);
        if((a.groupId!==undefined&&e.groupId!==a.groupId)||!e.shares.some(s=>s.userId===b.accountId)||(a.friendId!==undefined&&!e.shares.some(s=>s.userId===a.friendId)))continue;
        if(e.payment===undefined){unclassified++;continue;}if(e.payment!==false)continue;
        if((deletedOnly||a.deletedOnly)&&!e.deleted)continue;
        const t=Date.parse(e.updatedAt??'');if(!Number.isFinite(t)){unclassified++;continue;}
        if(t<lo||t>hi)continue;
        found.push(summary(e,a.includeDetails??true));
        if(found.length===limit)return {expenses:found,scanned,unclassified,complete:false,nextOffset:offset,warning:'Provider-visible changes only; deleted records may be omitted upstream.'};
      }
      if(rows.length<20)return {expenses:found,scanned,unclassified,complete:unclassified===0,nextOffset:null,warning:'Provider-visible changes only; deleted records may be omitted upstream.'};
    }
    return {expenses:found,scanned,unclassified,complete:false,nextOffset:offset,warning:'Partial provider-visible changes; continue paging.'};
  }
  add('search_modified_expenses',auditQuery,'Search ordinary expenses by provider modification timestamp, including old purchase dates and available deleted records; max 31 days. Not a complete historical audit.',true,false,true,a=>auditScan(a));
  add('list_deleted_expenses',auditQuery,'List provider-visible deleted ordinary expenses by modification window; absence is not proof no deletions occurred.',true,false,true,a=>auditScan(a,true));
  add('get_recurring_expense_settings',z.strictObject({expenseId:id}),'Read provider recurrence interval, series ID and next repeat; null means unknown. Does not start or stop anything.',true,false,true,async(a)=>{await checkAccount();const e=await provider.getExpense(a.expenseId);if(e.id!==a.expenseId||e.deleted||e.payment!==false||!e.shares.some(s=>s.userId===b.accountId))throw Error('Expense unavailable');return {expenseId:e.id,repeatInterval:e.repeatInterval??null,repeats:e.repeats??null,nextRepeat:e.nextRepeat??null,expenseBundleId:e.expenseBundleId??null};});
  add('get_expense_receipt_status',z.strictObject({expenseId:id}),'Check whether an owner-participating expense has a receipt. No receipt image, URL, upload or external fetch.',true,false,true,async(a)=>{
    await checkAccount();const e=await provider.getExpense(a.expenseId);
    if(e.id!==a.expenseId||e.payment!==false||e.deleted||!e.shares.some(s=>s.userId===b.accountId))throw Error('Expense unavailable');
    return {expenseId:e.id,hasReceipt:e.hasReceipt??null,contentAvailable:e.hasReceipt===true&&!!b.files&&(await b.controls()).privateFilesVerified===true&&(await b.controls()).receiptReadVerified===true};
  });
  add('retrieve_expense_receipt',z.strictObject({expenseId:id}),'Retrieve a provider-owned original receipt as an authenticated private file, never a raw storage URL; only PNG/JPEG, at most 5 MiB.',true,false,true,async(a)=>{const files=await requireFiles();await checkAccount();const image=await readReceiptImage(a.expenseId,b.accountId);if(!image)return {hasReceipt:false};await requireFiles();const delivered=await files.deliver({owner:b.ownerId,account:b.accountId,filename:image.meta.filename,mimeType:image.meta.mimeType,bytes:image.bytes});return {expenseId:a.expenseId,hasReceipt:true,meta:image.meta,fileId:opaqueFileId(delivered.fileId)};});
  add('preview_attach_expense_receipt',z.strictObject({expenseId:id,fileId}),'Stage attachment or replacement of a privately uploaded selected PNG/JPEG file. Review exact file, digest and target; native confirmation required. No arbitrary URL or provider write.',false,true,true,async(a)=>preview(await adapter.previewReceipt(a.expenseId,a.fileId)));
  add('get_settlement_history',expenseQuery,'Read existing recorded settlements only, not payment initiation or proof of external transfer. Provider repayment directions and confirmation status may be unavailable.',true,false,true,a=>scan(a,3,true));
  async function report(a:z.infer<typeof reportQuery>,includeRows=false){
    const {lo,hi}=bounds(a.datedAfter,a.datedBefore);await checkAccount();
    if(a.groupId!==undefined&&a.groupId!=='0'){
      const groups=await provider.listGroups();
      if(!groups.find(g=>g.id===a.groupId)?.members?.some((m:{id:string})=>m.id===b.accountId))throw Error('Group membership unavailable');
    }
    const expenses:Expense[]=[],seen=new Set<string>();let scanned=0,unclassified=0,excludedSettlements=0,reachedEnd=false;
    for(let page=0;page<(a.maxPages??3);page++){
      const rows=await provider.listExpenses({groupId:a.groupId,friendId:a.friendId,datedAfter:a.datedAfter,datedBefore:a.datedBefore,offset:page*100,limit:100});
      if(rows.length>100)throw Error('Invalid provider page');
      for(const e of rows){
        scanned++;if(seen.has(e.id))throw Error('Unstable report pagination');seen.add(e.id);
        const t=Date.parse(e.date);if(!Number.isFinite(t))throw Error('Invalid expense date');
        if(e.deleted||t<lo||t>hi||(a.groupId!==undefined&&e.groupId!==a.groupId))continue;
        if((a.groupId===undefined||a.groupId==='0'||a.friendId!==undefined)&&!e.shares.some(s=>s.userId===b.accountId))continue;
        if(a.friendId!==undefined&&!e.shares.some(s=>s.userId===a.friendId))continue;
        if(e.payment===undefined){unclassified++;continue;}
        if(e.payment===true){excludedSettlements++;continue;}
        expenses.push(e);
      }
      if(rows.length<100){reachedEnd=true;break;}
    }
    const complete=reachedEnd&&unclassified===0;
    const totals=summarizeSpending(expenses,b.accountId);
    return {scope:{groupId:a.groupId??null,friendId:a.friendId??null,datedAfter:a.datedAfter,datedBefore:a.datedBefore},complete,scanned,matched:expenses.length,unclassified,excludedSettlements,totals,...(includeRows?{rows:expenses}:{}),warning:complete?'Provider-visible expenses only; ownerOwed is the owner expense share, ownerPaid is cash recorded as paid. Currencies are separate.':'Partial coverage: do not present these subtotals as complete. Narrow the date window or increase the bounded page count.'};
  }
  add('get_spending_report',reportQuery,'Report category and currency totals for an explicit UTC date window up to 31 days. Owner-paid and owner-owed are distinct; never mix currencies, include settlements, or label partial coverage complete.',true,false,true,a=>report(a));
  add('get_group_expense_summary',reportQuery.extend({groupId:id}),'Summarize provider-visible group expenses by currency, category and participant in a bounded date window. Excludes settlement records; not current outstanding balances.',true,false,true,a=>report(a));
  const period=z.strictObject({label:z.string().min(1).max(40),datedAfter:date,datedBefore:date});
  add('get_spending_trends',z.strictObject({periods:z.array(period).min(2).max(6),groupId:group.optional(),friendId:id.optional(),maxPages:z.number().int().min(1).max(3).optional()}),'Compare two to six ordered nonoverlapping periods. Chart-ready currency-specific personal share and recorded paid totals, never mix currencies or compare incomplete periods.',true,false,true,async(a)=>{
    for(let i=0;i<a.periods.length;i++){bounds(a.periods[i].datedAfter,a.periods[i].datedBefore);if(i&&Date.parse(a.periods[i].datedAfter)<=Date.parse(a.periods[i-1].datedBefore))throw Error('Overlapping or unordered periods');}
    if(new Set(a.periods.map(p=>p.label)).size!==a.periods.length)throw Error('Duplicate period labels');
    const results=[];for(const p of a.periods){const r=await report({...p,groupId:a.groupId,friendId:a.friendId,maxPages:a.maxPages});results.push({label:p.label,...r});}
    const codes=[...new Set(results.flatMap(r=>r.totals.currencies.map(c=>c.currency)))];
    const series=codes.map(currency=>({currency,points:results.map(r=>({label:r.label,complete:r.complete,ownerOwed:r.complete?r.totals.currencies.find(c=>c.currency===currency)?.ownerOwed??'0.00':null,ownerPaid:r.complete?r.totals.currencies.find(c=>c.currency===currency)?.ownerPaid??'0.00':null}))}));
    const asMinor=(v:string)=>{const [w,f='']=v.split('.');return BigInt(w)*100n+BigInt(f.padEnd(2,'0'));};
    const decimal=(v:bigint)=>{const a=v<0n?-v:v;return (v<0n?'-':'')+(a/100n)+'.'+(a%100n).toString().padStart(2,'0');};
    const comparisons=series.flatMap(s=>s.points.slice(1).map((p,i)=>{
      const prior=s.points[i];const difference=p.ownerOwed!==null&&prior.ownerOwed!==null?asMinor(p.ownerOwed)-asMinor(prior.ownerOwed):null;
      return {currency:s.currency,from:prior.label,to:p.label,ownerShareChange:difference===null?null:decimal(difference)};
    }));
    return {complete:results.every(r=>r.complete),periods:results,series,comparisons,warning:'Plot each currency separately; null means incomplete, not zero. Compare equivalent-length periods for meaningful trends.'};
  });
  add('export_expenses',reportQuery.extend({format:z.enum(['csv','xlsx'])}),'Export complete bounded ordinary expense report into a private CSV or Excel file. Excludes settlement records, notes, internal references and contact data. Refuse incomplete coverage.',true,false,true,async(a)=>{
    const files=await requireFiles();const r=await report(a,true);if(!r.complete||!r.rows)throw Error('Incomplete export coverage');
    const rows=[['Expense ID','Date (UTC)','Description','Group ID','Currency','Category','Total','Owner paid','Owner share'],...r.rows.map(e=>{const s=e.shares.find(s=>s.userId===b.accountId);return [e.id,new Date(e.date).toISOString(),e.description,e.groupId,e.currency,e.category?.name??'',e.amount,s?.paid??'0.00',s?.owed??'0.00'];})];
    const filename='expenses.'+a.format,mimeType=a.format==='csv'?'text/csv':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',bytes=a.format==='csv'?csvBytes(rows):xlsxBytes(rows);
    await requireFiles();const delivered=await files.deliver({owner:b.ownerId,account:b.accountId,filename,mimeType,bytes});return {fileId:opaqueFileId(delivered.fileId),filename,mimeType,rows:r.matched,complete:true,scope:r.scope};
  });
  add('review_receipt_items',receiptReview,'Validate user-confirmed or ChatGPT-transcribed receipt line amounts against printed total, including tax, fees and negative discounts. No image access, storage or provider calls. Never fabricate unreadable items.',true,false,false,async(a)=>reviewReceipt(a.currency,a.total,a.lines));
  add('calculate_itemized_split',itemized,'Calculate exact per-item equal or explicit allocations including discounts, taxes and fees. Requires printed total and actual paid shares. No provider access or write; review result before staging a separate expense.',true,false,false,async(a)=>itemizedSplit(a));
  add('preview_live_expense_create',draft,'Stage incurred expense using original source reference, optional category and note. No provider write; fresh approval required.',false,false,true,async(a)=>preview(await adapter.previewCreate(a as Draft)));
  add('preview_live_expense_batch_create',z.strictObject({drafts:z.array(draft).length(2)}),'Stage exactly two incurred expenses; no provider write.',false,false,true,async(a)=>preview(await adapter.previewBatch(a.drafts)));
  add('preview_live_expense_update',patch.extend({expenseId:id}),'Stage an exact ordinary expense correction: description, date, group, currency, full amount and all shares, category, append notes or explicitly replace/remove notes while preserving internal markers. No provider write. Group and currency changes require explicit amount and all shares; the owner must remain a participant.',false,false,true,async(a)=>{const {expenseId,...p}=a;return preview(await adapter.previewExisting(expenseId,'update',p));});
  add('preview_expense_comment',z.strictObject({expenseId:id,content:textField}),'Stage a comment on an ordinary expense. Show the exact text and target; fresh explicit current-chat approval and native confirmation required before posting.',false,false,true,async(a)=>preview(await adapter.previewComment(a.expenseId,a.content)));
  add('preview_recurring_expense_change',z.strictObject({expenseId:id,repeatInterval}),'Stage only a recurrence schedule change. Splitwise may generate future expenses automatically; never means stop. Requires explicit approval of ongoing effects and separately verified live capability.',false,true,true,async(a)=>preview(await adapter.previewExisting(a.expenseId,'update',{repeatInterval:a.repeatInterval})));
  add('preview_delete_expense_comment',z.strictObject({expenseId:id,commentId:id}),'Stage deletion of your own active user comment only. Show exact comment and target; fresh explicit current-chat approval and native confirmation required. Never delete system history.',false,true,true,async(a)=>preview(await adapter.previewDeleteComment(a.expenseId,a.commentId)));
  for(const kind of ['delete','restore'] as const)add('preview_live_expense_'+kind,z.strictObject({expenseId:id}),'Stage '+kind+' of an ordinary expense. No provider write.',false,false,true,async(a)=>preview(await adapter.previewExisting(a.expenseId,kind)));
  add('get_bookkeeping_plan',op,'Read exact staged plan and expiry. Do not execute without fresh explicit current-chat approval. Eligibility advisory only.',true,false,false,a=>chat.getBookkeepingPlan(a.operationId,host));
  add('get_bookkeeping_status',op,'Read existing journal status and persisted verified receipts. Never retry unknown.',true,false,false,async(a)=>{
    const s=await adapter.status(a.operationId);return {...s,items:s.items.map(i=>({...i,retryable:['blocked','partial'].includes(s.state)&&i.state==='pending'&&!i.remoteId&&i.failureCode!=='possible_duplicate'&&i.failureCode!=='duplicate_source'}))};
  });
  add('cancel_bookkeeping_preview',op,'Cancel only an unsent preview at explicit owner request; releases reservations. Never cancel unknown.',false,true,false,async(a)=>{await adapter.cancel(a.operationId);return {state:'cancelled'};});
  add('reconcile_bookkeeping_outcome',op.extend({observedRemoteId:id.optional()}),'Read provider and reconcile exact observed outcome. Changes journal only, never resends.',false,false,true,a=>adapter.reconcileUnknown(a.operationId,a.observedRemoteId));
  add('execute_bookkeeping',op.extend({expectedPlan:plan}),'Execute exact stored plan only after explicit current-chat approval. Never scheduled/background writes. Native confirmation required. Never retry uncertain outcomes.',false,true,true,a=>chat.executeDelegated(a.operationId,a.expectedPlan,host));
  return Object.freeze(tools);
}
