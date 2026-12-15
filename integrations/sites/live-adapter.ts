// Runtime-independent Site execution adapter. Only the trusted host can construct
// an instance and invoke approveAndExecute from its authenticated owner review UI.
// Never register approveAndExecute as an MCP tool. No secrets or host-specific IDs.
import {prepareCreate,prepareBatch,prepareExisting,prepareComment,prepareDeleteComment,prepareReceipt,appendRawNote,replaceRawNote,structuralUpdate,matchesBefore,matchesAfter,verifyCreated} from './expense-plans.ts';
import type {Plan,Patch} from './expense-plans.ts';
import type {Draft,Expense,ExpenseProvider,ExpenseComment,ReceiptImage,ReceiptImageMeta} from '../../src/domain.ts';
import {cents,validate} from '../../src/domain.ts';
export interface Statement {
  bind(...values:(string|number|null)[]):Statement;
  first<T>():Promise<T|null>;
  run():Promise<{success:boolean;meta:{changes:number}}>;
}
export interface Database {
  prepare(sql:string):Statement;
  batch(statements:Statement[]):Promise<{success:boolean;meta:{changes:number}}[]>;
}
type Identity={owner:string;account:string};
type Envelope={plan:Plan;preserved:string|null;preservedAfter?:string};
type Row={id:string;owner:string;account:string;payload:string;digest:string;state:string;expires:number;progress:string};
type FailureCode='preflight_failed'|'possible_duplicate'|'duplicate_source'|'confirmed_not_applied'|'write_outcome_unknown';
export type VerifiedReceipt={expenseId:string;description:string;amount:string;currency:string;date:string;groupId:string;deleted:boolean;shares:{userId:string;paid:string;owed:string}[]};
type Item={index:number;state:'pending'|'sending'|'verified'|'unknown';remoteId?:string;failureCode?:FailureCode;duplicateCandidateId?:string;receipt?:VerifiedReceipt;commentReceipt?:ExpenseComment;attachmentReceipt?:ReceiptImageMeta};
// Called only after the operation-specific verification succeeds. Persist the
// actual receipt in the same journal transition as verified, not a separate write.
function verifiedReceipt(e:Expense):VerifiedReceipt{
  if(e.payment!==false||typeof e.deleted!=='boolean'||!validRemoteId(e.id))throw Error('Unverified receipt');
  const d=validate({sourceRef:'receipt',description:e.description,amount:e.amount,currency:e.currency,date:new Date(e.date).toISOString(),groupId:e.groupId,shares:e.shares});
  return {expenseId:e.id,description:d.description,amount:d.amount,currency:d.currency,date:d.date,groupId:d.groupId,deleted:e.deleted,shares:d.shares};
}
// Only a trusted provider adapter may raise this, solely with positive proof that
// this particular mutation was not dispatched or definitively had no effect.
// Never map timeouts, generic HTTP errors, lost responses or failed GETs to it.
export class ConfirmedWriteNotApplied extends Error {
  constructor(){super('confirmed_not_applied');this.name='ConfirmedWriteNotApplied';}
}
class PreflightFailure extends Error {
  readonly code:FailureCode;readonly candidateId?:string;
  constructor(code:FailureCode,candidateId?:string){super(code);this.code=code;this.candidateId=candidateId;}
}
export class SourceConflict extends Error {
  readonly code:'source_already_recorded'|'source_outcome_unknown'|'source_reserved';readonly operationId:string;
  constructor(code:SourceConflict['code'],operationId:string){super(code);this.name='SourceConflict';this.code=code;this.operationId=operationId;}
}
type Review={id:string;digest:string;expires:number;plan:Plan};
export interface Host {
  // Trusted, server-resolved owner identity and configured provider account.
  requireOwner():Promise<Identity>;
  // Consult the private owner control, not a tool argument or model assertion.
  writesEnabled():Promise<boolean>;
  // Private server-owned capability gates, false by default.
  recurrenceEnabled?():Promise<boolean>;
  commentDeletionEnabled?():Promise<boolean>;
  receiptUploadEnabled?():Promise<boolean>;
  // Verify the actual private review action, including owner session/CSRF,
  // displayed immutable plan, digest, expiry and already-incurred attestation.
  // The database CAS independently prevents replay.
  verifyOwnerReview(review:Review,identity:Identity):Promise<boolean>;
}
const sql=[
  'CREATE TABLE IF NOT EXISTS emcp_v12_operations (id TEXT PRIMARY KEY, owner TEXT NOT NULL, account TEXT NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL, state TEXT NOT NULL, expires INTEGER NOT NULL, progress TEXT NOT NULL)',
  "CREATE UNIQUE INDEX IF NOT EXISTS emcp_v12_account_lock ON emcp_v12_operations(account) WHERE state IN ('sending','unknown')",
  'CREATE TABLE IF NOT EXISTS emcp_v12_sources (account TEXT NOT NULL, source TEXT NOT NULL, operation_id TEXT NOT NULL, PRIMARY KEY(account,source))'
];
const hash=async(value:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),b=>b.toString(16).padStart(2,'0')).join('');
const itemsFor=(p:Plan):Draft[]=>p.kind==='create'?[p.draft]:p.kind==='batch'?p.drafts:[];
function strictlyOrdinary(d:Draft){
  if(!d||Object.keys(d).some(k=>!['sourceRef','description','amount','currency','date','groupId','shares','notes','categoryId','repeatInterval'].includes(k)))throw Error('Unsupported expense field');
  if(Date.parse(d.date)>Date.now())throw Error('Expense must already have occurred');
}
function retained(e:Expense){
  if(typeof e.notes!=='string'||typeof e.hasReceipt!=='boolean')throw Error('Unverified existing metadata');
  return hash(JSON.stringify([e.notes,e.hasReceipt]));
}
function validRemoteId(s:string){return typeof s==='string'&&/^[1-9]\d{0,15}$/.test(s)&&Number.isSafeInteger(Number(s));}
function similar(a:string,b:string){
  const tokens=(v:string)=>new Set(v.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)??[]);
  const aa=tokens(a),bb=tokens(b),n=[...aa].filter(t=>bb.has(t)).length;
  return aa.size+bb.size>0&&n/(aa.size+bb.size-n)>=0.7;
}
export class SiteExecutionAdapter {
  private db:Database;private provider:ExpenseProvider;private host:Host;
  constructor(db:Database,provider:ExpenseProvider,host:Host){this.db=db;this.provider=provider;this.host=host;}
  async migrate(){for(const statement of sql){const result=await this.db.prepare(statement).run();if(!result.success)throw Error('Migration failed');}}
  private async identity(){
    const i=await this.host.requireOwner();
    if(!i.owner||!i.account||this.provider.id!=='splitwise')throw Error('Owner or provider unavailable');
    return i;
  }
  private async verifiedIdentity(){const i=await this.identity();if(await this.provider.accountId()!==i.account)throw Error('Provider account mismatch');return i;}
  private async row(id:string,i:Identity){
    const r=await this.db.prepare('SELECT * FROM emcp_v12_operations WHERE id=? AND owner=? AND account=?').bind(id,i.owner,i.account).first<Row>();
    if(!r)throw Error('Operation not found');if(await hash(r.payload)!==r.digest)throw Error('Plan integrity failure');return r;
  }
  private async reserve(i:Identity,plan:Plan,preserved:string|null,preservedAfter?:string){
    const id=crypto.randomUUID(),payload=JSON.stringify({plan,preserved,...(preservedAfter!==undefined?{preservedAfter}:{})} satisfies Envelope),digest=await hash(payload),expires=Date.now()+15*60*1000;
    const items:Item[]=Array.from({length:Math.max(1,itemsFor(plan).length)},(_,index)=>({index,state:'pending'}));
    const statements=[this.db.prepare("INSERT INTO emcp_v12_operations VALUES(?,?,?,?,?,'previewed',?,?)").bind(id,i.owner,i.account,payload,digest,expires,JSON.stringify(items))];
    // D1 batch is atomic: one duplicated source rolls the entire reservation back.
    for(const d of itemsFor(plan)){
      const source=await hash(d.sourceRef);
      const reservation=await this.db.prepare('SELECT operation_id FROM emcp_v12_sources WHERE account=? AND source=?').bind(i.account,source).first<{operation_id:string}>();
      if(reservation){
        const previous=await this.row(reservation.operation_id,i);
        const priorDrafts=itemsFor((JSON.parse(previous.payload) as Envelope).plan);
        const index=priorDrafts.findIndex(x=>x.sourceRef===d.sourceRef);
        const item=(JSON.parse(previous.progress) as Item[]).find(x=>x.index===index);
        if(index<0||!item)throw Error('Invalid source reservation');
        if(item.state==='verified')throw new SourceConflict('source_already_recorded',previous.id);
        if(previous.state==='unknown'||previous.state==='sending'||item.state==='unknown'||item.state==='sending')throw new SourceConflict('source_outcome_unknown',previous.id);
        // Legacy blocked/partial pending items have never passed the persisted
        // send boundary. Transfer only this reservation, atomically with the
        // new plan; keep the old operation immutable and all verified sources.
        if(!['blocked','partial'].includes(previous.state)||item.state!=='pending'||item.remoteId)throw new SourceConflict('source_reserved',previous.id);
        statements.push(this.db.prepare("DELETE FROM emcp_v12_sources WHERE account=? AND source=? AND operation_id=? AND EXISTS (SELECT 1 FROM emcp_v12_operations WHERE id=? AND owner=? AND account=? AND state=? AND progress=?)").bind(i.account,source,previous.id,previous.id,i.owner,i.account,previous.state,previous.progress));
      }
      statements.push(this.db.prepare('INSERT INTO emcp_v12_sources VALUES(?,?,?)').bind(i.account,source,id));
    }
    const result=await this.db.batch(statements);
    if(result.some(r=>!r.success))throw Error('Reservation failed');
    return {id,digest,expires,plan};
  }
  async previewCreate(d:Draft){strictlyOrdinary(d);if(d.repeatInterval!==undefined&&!await this.host.recurrenceEnabled?.())throw Error('Recurrence disabled');const i=await this.verifiedIdentity(),plan=prepareCreate(d);if(d.categoryId!==undefined)await this.assertCategory(d.categoryId);return this.reserve(i,plan,null);}
  async previewBatch(ds:Draft[]){
    if(!Array.isArray(ds)||ds.length<1||ds.length>20)throw Error('Invalid batch');
    ds.forEach(strictlyOrdinary);if(ds.some(d=>d.repeatInterval!==undefined))throw Error('Recurring batch unavailable');
    const i=await this.verifiedIdentity(),plan=prepareBatch(ds);for(const categoryId of new Set(ds.map(d=>d.categoryId).filter((x):x is string=>x!==undefined)))await this.assertCategory(categoryId);return this.reserve(i,plan,null);
  }
  async previewExisting(id:string,kind:'update'|'delete'|'restore',patch?:Patch){
    if(!validRemoteId(id))throw Error('Invalid target');
    const i=await this.verifiedIdentity(),current=await this.provider.getExpense(id);
    if(current.id!==id||!current.shares.some(s=>s.userId===i.account))throw Error('Unexpected or unauthorized expense');
    if(patch?.repeatInterval!==undefined&&!await this.host.recurrenceEnabled?.())throw Error('Recurrence disabled');
    if(current.repeats===true&&(kind!=='update'||patch?.repeatInterval===undefined))throw Error('Change recurrence separately; series effects require verification');
    const plan=prepareExisting(current,kind,patch);
    if(plan.kind==='update'&&structuralUpdate(plan.patch))await this.checkUpdateScope(plan,i);
    if(plan.kind==='update'&&plan.patch.categoryId!==undefined)await this.assertCategory(plan.patch.categoryId);
    const preserved=await retained(current);
    const preservedAfter=plan.kind==='update'&&plan.patch.replaceNote!==undefined?await retained({...current,notes:replaceRawNote(current.notes,plan.patch.replaceNote)}):plan.kind==='update'&&plan.patch.appendNote!==undefined?await retained({...current,notes:appendRawNote(current.notes,plan.patch.appendNote)}):undefined;
    return this.reserve(i,plan,preserved,preservedAfter);
  }
  private async assertCategory(categoryId:string){
    if(!this.provider.listCategories)throw Error('Categories unavailable');
    const categories=await this.provider.listCategories();
    if(!categories.some(p=>p.subcategories.some(s=>s?.id===categoryId)))throw Error('Selectable subcategory required');
  }
  async previewComment(id:string,content:string){
    if(!validRemoteId(id)||!this.provider.expenseComments||!this.provider.createComment)throw Error('Comment unavailable');
    const i=await this.verifiedIdentity(),current=await this.provider.getExpense(id);
    if(current.id!==id||!current.shares.some(s=>s.userId===i.account))throw Error('Expense access unavailable');
    return this.reserve(i,prepareComment(current,content),await retained(current));
  }
  async previewDeleteComment(expenseId:string,commentId:string){
    if(this.host.commentDeletionEnabled&&!await this.host.commentDeletionEnabled())throw Error('Comment deletion disabled');
    if(!validRemoteId(expenseId)||!validRemoteId(commentId)||!this.provider.expenseComments||!this.provider.deleteComment)throw Error('Comment unavailable');
    const i=await this.verifiedIdentity(),current=await this.provider.getExpense(expenseId);
    if(current.id!==expenseId||!current.shares.some(s=>s.userId===i.account))throw Error('Expense access unavailable');
    const rows=(await this.provider.expenseComments(expenseId)).filter(c=>c.id===commentId);
    if(rows.length!==1)throw Error('Exact comment required');
    return this.reserve(i,prepareDeleteComment(current,rows[0],i.account),await retained(current));
  }
  async previewReceipt(expenseId:string,fileId:string){
    if(!await this.host.receiptUploadEnabled?.()||!validRemoteId(expenseId)||!this.provider.readReceiptImage||!this.provider.loadReceiptInput||!this.provider.attachReceiptImage)throw Error('Receipt upload unavailable');
    const i=await this.verifiedIdentity(),current=await this.provider.getExpense(expenseId);
    if(current.id!==expenseId||!current.shares.some(s=>s.userId===i.account))throw Error('Expense access unavailable');
    const image=await this.provider.loadReceiptInput(expenseId,fileId,i.account),prior=await this.provider.readReceiptImage(expenseId,i.account);
    const plan=prepareReceipt(current,fileId,image.meta,prior?.meta.sha256??null);
    return this.reserve(i,plan,await retained(current),await retained({...current,hasReceipt:true}));
  }
  private async verifyAttachment(plan:Extract<Plan,{kind:'attach_receipt'}>,account:string,preserved:string|null){
    if(!this.provider.readReceiptImage)throw Error('Receipt read-back unavailable');
    const current=await this.provider.getExpense(plan.before.id);
    if(!matchesAfter(plan,current)||!current.shares.some(s=>s.userId===account)||await retained(current)!==preserved)throw Error('Receipt expense read-back mismatch');
    const image=await this.provider.readReceiptImage(plan.before.id,account);
    if(!image||JSON.stringify(image.meta)!==JSON.stringify(plan.image))throw Error('Receipt bytes not independently verified');
    return image.meta;
  }
  private async verifyDeletedComment(plan:Extract<Plan,{kind:'delete_comment'}>,account:string){
    if(!this.provider.expenseComments||plan.comment.author?.id!==account)throw Error('Comment verification unavailable');
    const matches=(await this.provider.expenseComments(plan.before.id)).filter(c=>c.id===plan.comment.id);
    if(matches.length!==1)throw Error('Deleted comment tombstone unavailable; do not retry');
    const c=matches[0];
    if(c.expenseId!==plan.before.id||c.type!=='User'||c.author?.id!==account||c.createdAt!==plan.comment.createdAt||c.content!==plan.comment.content||!c.deletedAt)throw Error('Deleted comment read-back mismatch');
    return c;
  }
  private async verifyComment(plan:Extract<Plan,{kind:'comment'}>,remoteId:string,account:string){
    if(!this.provider.expenseComments)throw Error('Comment verification unavailable');
    const rows=await this.provider.expenseComments(plan.before.id);
    const matches=rows.filter(c=>c.id===remoteId);
    if(matches.length!==1)throw Error('Comment ID not independently verified');
    const comment=matches[0];
    if(comment.expenseId!==plan.before.id||comment.type!=='User'||comment.deletedAt!==null||comment.author?.id!==account||comment.content!==plan.content||!comment.createdAt)throw Error('Comment read-back mismatch');
    return comment;
  }
  async status(id:string){const r=await this.row(id,await this.identity());return {id:r.id,state:r.state,items:JSON.parse(r.progress) as Item[]};}
  // Owner-scoped read only. The plan is parsed from the same integrity-checked
  // journal row used by execution, never reconstructed from chat or a receipt.
  // Eligibility is advisory: execution must still recheck every authorization,
  // reservation, expiry, account lock and provider preflight, with fresh approval.
  async getBookkeepingPlan(id:string){
    const i=await this.identity(),r=await this.row(id,i);
    const {plan}=JSON.parse(r.payload) as Envelope;
    const items=JSON.parse(r.progress) as Item[];
    const expired=Date.now()>=r.expires;
    const lock=await this.db.prepare("SELECT id FROM emcp_v12_operations WHERE account=? AND state IN ('sending','unknown')").bind(i.account).first<{id:string}>();
    let reservationsIntact=true;
    if(r.state==='previewed'){
      for(const d of itemsFor(plan)){
        const reservation=await this.db.prepare('SELECT operation_id FROM emcp_v12_sources WHERE account=? AND source=?').bind(i.account,await hash(d.sourceRef)).first<{operation_id:string}>();
        if(reservation?.operation_id!==r.id)reservationsIntact=false;
      }
    }
    const reason=r.state!=='previewed'?'not_previewed'
      :expired?'preview_expired'
      :!items.length||items.some(x=>x.state!=='pending'||x.remoteId!==undefined)||!reservationsIntact?'journal_inconsistent'
      :lock?'account_locked'
      :!await this.host.writesEnabled()?'writes_disabled'
      :'fresh_approval_required';
    return {operationId:r.id,state:r.state,plan,expiresAt:new Date(r.expires).toISOString(),
      expired,eligibleForReview:reason==='fresh_approval_required',reason,items};
  }
  async review(id:string):Promise<Review>{const r=await this.row(id,await this.identity());if(r.state!=='previewed'||Date.now()>=r.expires)throw Error('Review unavailable');return {id:r.id,digest:r.digest,expires:r.expires,plan:(JSON.parse(r.payload) as Envelope).plan};}
  // Cancels only unsent previews; release source reservations atomically and never
  // release reservations after a send, including an ambiguous network outcome.
  async cancel(id:string){
    const i=await this.identity();await this.row(id,i);
    const result=await this.db.batch([
      this.db.prepare("UPDATE emcp_v12_operations SET state='cancelled' WHERE id=? AND owner=? AND account=? AND state='previewed'").bind(id,i.owner,i.account),
      this.db.prepare("DELETE FROM emcp_v12_sources WHERE operation_id=? AND account=? AND EXISTS (SELECT 1 FROM emcp_v12_operations WHERE id=? AND state='cancelled')").bind(id,i.account,id)
    ]);
    if(result.some(r=>!r.success)||result[0].meta.changes!==1)throw Error('Cannot cancel');
  }
  private async persist(r:Row,state:string,items:Item[]){
    const res=await this.db.prepare("UPDATE emcp_v12_operations SET state=?,progress=? WHERE id=? AND owner=? AND account=? AND state='sending'").bind(state,JSON.stringify(items),r.id,r.owner,r.account).run();
    if(!res.success||res.meta.changes!==1)throw Error('Journal transition failed');
  }
  // A similar amount/merchant is not proof of duplication. Only relax that
  // heuristic when the candidate is tied to a verified, owner-scoped journal
  // entry with its original marker and an independently read-back exact draft.
  // Distinct canonical references AND distinct purchase times are required.
  // The host/user must supply genuine original source evidence; this adapter
  // cannot independently authenticate emails. Unlinked/manual rows stay blocked.
  private async distinctRecordedPurchase(d:Draft,e:Expense,i:Identity):Promise<boolean>{
    const marker=e.notes.split(/\r?\n/).map(line=>/^\[expense-mcp:([0-9a-f-]{36}):(\d+)\]$/.exec(line)).filter(m=>m!==null);
    if(marker.length!==1)return false;
    const m=marker[0]!;
    const row=await this.db.prepare('SELECT * FROM emcp_v12_operations WHERE id=? AND owner=? AND account=?').bind(m[1],i.owner,i.account).first<Row>();
    if(!row||await hash(row.payload)!==row.digest)return false;
    const index=Number(m[2]),prior=itemsFor((JSON.parse(row.payload) as Envelope).plan)[index];
    const item=(JSON.parse(row.progress) as Item[]).find(x=>x.index===index);
    if(!prior||item?.state!=='verified'||item.remoteId!==e.id)return false;
    if(prior.sourceRef===d.sourceRef)throw new PreflightFailure('duplicate_source',e.id);
    const namespace=(ref:string)=>/^(gmail|outlook|order):[^\s:]+$/.exec(ref)?.[1];
    const ns=namespace(d.sourceRef);
    // Do not treat alternate references for the same purchase as distinct.
    // Five minutes is a conservative minimum for timestamp separation, not
    // an assertion that purchases closer together are duplicates.
    if(!ns||ns!==namespace(prior.sourceRef)||Math.abs(Date.parse(prior.date)-Date.parse(d.date))<300000)return false;
    return verifyCreated(prior,e,e.id,m[0])&&verifyCreated(prior,await this.provider.getExpense(e.id),e.id,m[0]);
  }
  private async checkUpdateScope(plan:Extract<Plan,{kind:'update'}>,i:Identity){
    if(plan.patch.currency!==undefined){if(!this.provider.listCurrencies||!(await this.provider.listCurrencies()).includes(plan.after.currency))throw Error('Provider currency unavailable');}
    if(!plan.after.shares.some(s=>s.userId===i.account))throw Error('Owner must remain a participant');
    if(plan.before.groupId!==plan.after.groupId&&plan.before.groupId!=='0'){
      const groups=await this.provider.listGroups() as {id:string;members?:{id:string}[]}[];
      if(!groups.find(g=>g.id===plan.before.groupId)?.members?.some(m=>m.id===i.account))throw Error('Original group membership unavailable');
    }
    await this.eligible({sourceRef:'edit:'+plan.before.id,description:plan.after.description,amount:plan.after.amount,currency:plan.after.currency,date:plan.after.date,groupId:plan.after.groupId,shares:plan.after.shares},i,plan.before.id);
  }
  private async eligible(d:Draft,i:Identity,excludeId?:string){
    const account=i.account;
    // Require actual owner participation; do not record obligations solely for others.
    if(!d.shares.some(s=>s.userId===account))throw Error('Owner is not a participant');
    const rows=(d.groupId==='0'?await this.provider.listFriends():await this.provider.listGroups()) as {id:string;members?:{id:string}[]}[];
    const members=d.groupId==='0'?[account,...rows.map(x=>x.id)]:rows.find(x=>x.id===d.groupId)?.members?.map(x=>x.id);
    if(!members||d.shares.some(s=>!members.includes(s.userId)))throw Error('Participant membership not verified');
    const when=Date.parse(d.date),span=7*86400000,seen=new Set<string>();
    for(let page=0;page<10;page++){
      const expenses=await this.provider.listExpenses({groupId:d.groupId,datedAfter:new Date(when-span).toISOString(),datedBefore:new Date(when+span).toISOString(),offset:page*100,limit:100});
      if(expenses.length>100)throw Error('Invalid duplicate scan');
      for(const e of expenses){
        if(!e.id||seen.has(e.id))throw Error('Unstable duplicate pagination');seen.add(e.id);
        if(e.id===excludeId||e.deleted||e.groupId!==d.groupId||e.currency!==d.currency)continue;
        if(!Number.isFinite(Date.parse(e.date)))throw Error('Unverified expense date');
        if(Math.abs(Date.parse(e.date)-when)>span)continue;
        if(d.sourceRef.startsWith('order:')&&[...e.notes.matchAll(/(?:^|\s)Order\s*#\s*([A-Za-z0-9._-]+)(?=\s|$)/gi)].some(m=>m[1]===d.sourceRef.slice(6)))throw new PreflightFailure('duplicate_source',e.id);
        if(cents(e.amount)===cents(d.amount)&&similar(e.description,d.description)&&!await this.distinctRecordedPurchase(d,e,i))throw new PreflightFailure('possible_duplicate',e.id);
      }
      if(expenses.length<100)return;
    }
    throw Error('Incomplete duplicate scan');
  }
  private async dispatch<T>(item:Item,send:()=>Promise<T>):Promise<T>{
    try{return await send();}
    catch(e){
      // This catch wraps only the mutation call, never journal writes or GETs.
      if(e instanceof ConfirmedWriteNotApplied){
        item.state='pending';delete item.remoteId;
        throw new PreflightFailure('confirmed_not_applied');
      }
      throw e;
    }
  }
  // Server-side owner review handler only. Existing v15 authorization unchanged.
  async approveAndExecute(id:string){
    return this.executeAuthorized(id,(review,identity)=>this.host.verifyOwnerReview(review,identity));
  }
  // Explicitly separate delegated owner authorization from proof of a human
  // review. Only a trusted host can supply this policy callback. Never accept
  // a model-provided approval flag or expose this generic method as a tool.
  async executeWithOwnerDelegation(id:string,expectedDigest:string,authorize:(review:Review,identity:Identity)=>Promise<boolean>){
    return this.executeAuthorized(id,(review,identity)=>review.digest===expectedDigest?authorize(review,identity):Promise.resolve(false),expectedDigest);
  }
  private async executeAuthorized(id:string,authorize:(review:Review,identity:Identity)=>Promise<boolean>,expectedDigest?:string){
    const i=await this.identity(),r=await this.row(id,i);
    if(expectedDigest!==undefined&&r.digest!==expectedDigest)throw Error('Plan changed');
    if(r.state!=='previewed')return this.status(id);
    const {plan,preserved,preservedAfter}=JSON.parse(r.payload) as Envelope,review={id,digest:r.digest,expires:r.expires,plan};
    if(Date.now()>=r.expires||!await this.host.writesEnabled()||!await authorize(review,i))throw Error('Owner authorization unavailable');
    // The single account lock and CAS are atomic in D1; an unknown outcome
    // blocks all further writes for the account until operator reconciliation.
    const claim=await this.db.prepare("UPDATE emcp_v12_operations SET state='sending' WHERE id=? AND owner=? AND account=? AND digest=? AND state='previewed' AND expires>?").bind(id,i.owner,i.account,r.digest,Date.now()).run();
    if(!claim.success||claim.meta.changes!==1)throw Error('Approval already used or unavailable');
    const items=JSON.parse(r.progress) as Item[],drafts=itemsFor(plan);
    let active:Item|undefined;
    let currentExpense:Expense|undefined;
    let upload:ReceiptImage|undefined;
    let existingComments:ExpenseComment[]=[];
    try{
      if(await this.provider.accountId()!==i.account)throw Error('Provider account mismatch');
      for(const item of items){
        active=item;
        if(drafts.length){const d=drafts[item.index];if(d.repeatInterval!==undefined&&!await this.host.recurrenceEnabled?.())throw Error('Recurrence disabled');if(d.categoryId!==undefined)await this.assertCategory(d.categoryId);await this.eligible(d,i);}
        else{
          if(!('before' in plan))throw Error('Invalid plan');
          const current=await this.provider.getExpense(plan.before.id);currentExpense=current;
          if(!matchesBefore(plan,current)||await retained(current)!==preserved||!current.shares.some(s=>s.userId===i.account))throw Error('Stale or unauthorized expense');
          if(plan.kind==='update'&&plan.patch.repeatInterval!==undefined&&!await this.host.recurrenceEnabled?.())throw Error('Recurrence disabled');
          if(current.repeats===true&&plan.kind!=='comment'&&plan.kind!=='delete_comment'&&(plan.kind!=='update'||plan.patch.repeatInterval===undefined))throw Error('Series edit unavailable');
          if(plan.kind==='update'&&plan.patch.categoryId!==undefined)await this.assertCategory(plan.patch.categoryId);
          if(plan.kind==='update'&&structuralUpdate(plan.patch))await this.checkUpdateScope(plan,i);
          if(plan.kind==='comment'){
            if(!this.provider.expenseComments||!this.provider.createComment)throw Error('Comment unavailable');
            existingComments=await this.provider.expenseComments(plan.before.id);
            if(existingComments.some(c=>c.author?.id===i.account&&c.type==='User'&&c.deletedAt===null&&c.content===plan.content))throw new PreflightFailure('possible_duplicate');
          }
          if(plan.kind==='attach_receipt'){
            if(!await this.host.receiptUploadEnabled?.()||!this.provider.readReceiptImage||!this.provider.loadReceiptInput||!this.provider.attachReceiptImage)throw Error('Receipt upload disabled');
            const prior=await this.provider.readReceiptImage(plan.before.id,i.account);
            if((prior?.meta.sha256??null)!==plan.previousSha256)throw Error('Receipt changed');
            upload=await this.provider.loadReceiptInput(plan.before.id,plan.fileId,i.account);
            if(JSON.stringify(upload.meta)!==JSON.stringify(plan.image))throw Error('Receipt file changed');
          }
          if(plan.kind==='delete_comment'){
            if(this.host.commentDeletionEnabled&&!await this.host.commentDeletionEnabled())throw Error('Comment deletion disabled');
            if(!this.provider.expenseComments||!this.provider.deleteComment)throw Error('Comment deletion unavailable');
            const rows=(await this.provider.expenseComments(plan.before.id)).filter(c=>c.id===plan.comment.id);
            if(rows.length!==1||JSON.stringify(rows[0])!==JSON.stringify(plan.comment)||rows[0].author?.id!==i.account||rows[0].type!=='User'||rows[0].deletedAt!==null)throw Error('Comment changed or unauthorized');
          }
          if(plan.kind==='update'&&!this.provider.updateExpense||plan.kind==='delete'&&!this.provider.deleteExpense||plan.kind==='restore'&&!this.provider.restoreExpense)throw Error('Mutation unavailable');
        }
        if(Date.now()>=r.expires||!await this.host.writesEnabled())throw Error('Write permission expired or disabled');
        item.state='sending';await this.persist(r,'sending',items);
        if(drafts.length){
          const d=drafts[item.index],marker='[expense-mcp:'+id+':'+item.index+']';
          const remote=await this.dispatch(item,()=>this.provider.createExpense(d,marker));
          if(!validRemoteId(remote))throw Error('Unexpected provider ID');
          item.remoteId=remote;await this.persist(r,'sending',items);
          const actual=await this.provider.getExpense(remote);
          if(!verifyCreated(d,actual,remote,marker))throw Error('Creation read-back mismatch');
          item.receipt=verifiedReceipt(actual);
        }else if(plan.kind==='comment'){
          const remote=await this.dispatch(item,()=>this.provider.createComment!(plan.before.id,plan.content));
          if(!validRemoteId(remote)||existingComments.some(c=>c.id===remote))throw Error('Unexpected comment ID');
          item.remoteId=remote;await this.persist(r,'sending',items);
          item.commentReceipt=await this.verifyComment(plan,remote,i.account);
        }else if(plan.kind==='attach_receipt'){
          item.remoteId=plan.before.id;await this.persist(r,'sending',items);
          await this.dispatch(item,()=>this.provider.attachReceiptImage!(plan.before.id,upload!));
          item.attachmentReceipt=await this.verifyAttachment(plan,i.account,preservedAfter??preserved);
          item.receipt=verifiedReceipt(await this.provider.getExpense(plan.before.id));
        }else if(plan.kind==='delete_comment'){
          item.remoteId=plan.comment.id;await this.persist(r,'sending',items);
          await this.dispatch(item,()=>this.provider.deleteComment!(plan.before.id,plan.comment.id));
          item.commentReceipt=await this.verifyDeletedComment(plan,i.account);
        }else if('before' in plan){
          const target=plan.before.id;item.remoteId=target;
          if(plan.kind==='update'){
            const {appendNote,replaceNote,...fields}=plan.patch;
            const providerPatch={...fields,...(replaceNote!==undefined?{notes:replaceRawNote(currentExpense!.notes,replaceNote)}:appendNote!==undefined?{notes:appendRawNote(currentExpense!.notes,appendNote)}:{})};
            await this.dispatch(item,()=>this.provider.updateExpense!(target,providerPatch));
          }
          else if(plan.kind==='delete')await this.dispatch(item,()=>this.provider.deleteExpense!(target));
          else await this.dispatch(item,()=>this.provider.restoreExpense!(target));
          const actual=await this.provider.getExpense(target);
          if(!matchesAfter(plan,actual)||await retained(actual)!==(preservedAfter??preserved))throw Error('Mutation read-back mismatch');
          item.receipt=verifiedReceipt(actual);
        }
        item.state='verified';await this.persist(r,'sending',items);active=undefined;
      }
      await this.persist(r,'verified',items);
    }catch(e){
      // A generic exception after the send boundary is always uncertain.
      // Failed journal persistence leaves the account locked for investigation.
      if(active?.state==='sending'){
        active.state='unknown';active.failureCode='write_outcome_unknown';await this.persist(r,'unknown',items);
      }else{
        if(active){active.failureCode=e instanceof PreflightFailure?e.code:'preflight_failed';if(e instanceof PreflightFailure&&e.candidateId)active.duplicateCandidateId=e.candidateId;}
        await this.persist(r,items.some(x=>x.state==='verified')?'partial':'blocked',items);
      }
    }
    return this.status(id);
  }

  // Owner-only read-back of an ambiguous outcome. No provider mutation or retry.
  // Interrupted 'sending' rows require separate operator investigation and proof
  // the executor is stopped; never automatically unlock them.
  async reconcileUnknown(id:string,observedRemoteId?:string){
    const i=await this.verifiedIdentity(),r=await this.row(id,i);
    if(r.state!=='unknown')throw Error('Only unknown outcomes can be reconciled');
    const {plan,preserved,preservedAfter}=JSON.parse(r.payload) as Envelope,items=JSON.parse(r.progress) as Item[],drafts=itemsFor(plan);
    const item=items.find(x=>x.state==='unknown');
    if(!item||items.filter(x=>x.state==='unknown').length!==1)throw Error('Ambiguous journal');
    // A comment without a persisted provider ID cannot be uniquely attributed
    // to this dispatch. Keep it locked for operator investigation; no retry.
    if(plan.kind==='comment'||plan.kind==='delete_comment'){
      if(!item.remoteId||!validRemoteId(item.remoteId)||(observedRemoteId!==undefined&&observedRemoteId!==item.remoteId))throw Error('Persisted comment ID required');
      if(plan.kind==='delete_comment'&&item.remoteId!==plan.comment.id)throw Error('Comment ID mismatch');
      item.commentReceipt=plan.kind==='delete_comment'?await this.verifyDeletedComment(plan,i.account):await this.verifyComment(plan,item.remoteId,i.account);
      item.state='verified';delete item.failureCode;
      const result=await this.db.prepare("UPDATE emcp_v12_operations SET state='verified',progress=? WHERE id=? AND owner=? AND account=? AND state='unknown' AND progress=?").bind(JSON.stringify(items),id,i.owner,i.account,r.progress).run();
      if(!result.success||result.meta.changes!==1)throw Error('Concurrent reconciliation');
      return this.status(id);
    }
    if(plan.kind==='attach_receipt'){
      if(item.remoteId!==plan.before.id||(observedRemoteId!==undefined&&observedRemoteId!==item.remoteId))throw Error('Receipt target mismatch');
      item.attachmentReceipt=await this.verifyAttachment(plan,i.account,preservedAfter??preserved);
      item.receipt=verifiedReceipt(await this.provider.getExpense(plan.before.id));item.state='verified';delete item.failureCode;
      const result=await this.db.prepare("UPDATE emcp_v12_operations SET state='verified',progress=? WHERE id=? AND owner=? AND account=? AND state='unknown' AND progress=?").bind(JSON.stringify(items),id,i.owner,i.account,r.progress).run();
      if(!result.success||result.meta.changes!==1)throw Error('Concurrent reconciliation');return this.status(id);
    }
    const target=drafts.length?(item.remoteId??observedRemoteId):('before' in plan?plan.before.id:undefined);
    if(!target||!validRemoteId(target)||(observedRemoteId!==undefined&&observedRemoteId!==target))throw Error('Exact observed provider ID required');
    const actual=await this.provider.getExpense(target);
    const verified=drafts.length?verifyCreated(drafts[item.index],actual,target,'[expense-mcp:'+id+':'+item.index+']'):matchesAfter(plan,actual)&&await retained(actual)===(preservedAfter??preserved);
    if(!verified)throw Error('Desired state not independently verified; do not retry');
    item.receipt=verifiedReceipt(actual);item.remoteId=target;item.state='verified';delete item.failureCode;
    const next=items.every(x=>x.state==='verified')?'verified':'partial';
    const result=await this.db.prepare("UPDATE emcp_v12_operations SET state=?,progress=? WHERE id=? AND owner=? AND account=? AND state='unknown' AND progress=?").bind(next,JSON.stringify(items),id,i.owner,i.account,r.progress).run();
    if(!result.success||result.meta.changes!==1)throw Error('Concurrent reconciliation');
    return this.status(id);
  }
}
