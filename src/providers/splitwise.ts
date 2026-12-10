import type { Draft, Expense, ExpenseProvider } from '../domain.ts';
const BASE='https://secure.splitwise.com/api/v3.0/';
type Obj=Record<string,any>;
function numericId(s:string,allowZero=false):number {if(!/^\d+$/.test(s)||!Number.isSafeInteger(Number(s))||Number(s)<(allowZero?0:1))throw new Error('Invalid Splitwise ID');return Number(s);}
function normalize(e:Obj):Expense {if(!e||e.id==null||!Array.isArray(e.users))throw new Error('Unexpected Splitwise expense response');return {id:String(e.id),description:String(e.description),amount:String(e.cost),currency:String(e.currency_code),date:String(e.date),groupId:String(e.group_id??0),notes:String(e.details??''),deleted:!!e.deleted_at,shares:e.users.map((u:Obj)=>({userId:String(u.user_id??u.user?.id),paid:String(u.paid_share),owed:String(u.owed_share)}))};}
export class SplitwiseProvider implements ExpenseProvider {
  readonly id='splitwise'; private key:string;private request:typeof fetch;
  constructor(key:string,request:typeof fetch=fetch){if(!key)throw new Error('Set SPLITWISE_API_KEY securely');this.key=key;this.request=request;}
  capabilities(){return ['list_groups','list_friends','list_expenses','get_expense','search_expenses','check_duplicates','preview_expense','local_approved_create','reconcile'];}
  private async call(path:string,query?:Record<string,string>,body?:Obj):Promise<Obj>{
    const url=new URL(path,BASE);if(query)url.search=new URLSearchParams(query).toString();
    const res=await this.request(url,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${this.key}`,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!res.ok)throw new Error(`Splitwise HTTP ${res.status}`);
    const reader=res.body?.getReader();if(!reader)throw new Error('Empty response');let size=0;const chunks:Uint8Array[]=[];while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>16*1024*1024){await reader.cancel();throw new Error('Response exceeds limit');}chunks.push(value);}const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!data||typeof data!=='object'||data.success===false||(data.errors&&Object.keys(data.errors).length))throw new Error('Splitwise rejected request');return data;
  }
  async accountId(){const x=await this.call('get_current_user');if(x.user?.id==null)throw new Error('Missing account ID');return String(x.user.id);}
  async listGroups(){const x=await this.call('get_groups');if(!Array.isArray(x.groups))throw new Error('Unexpected response');return x.groups.map((g:Obj)=>({id:String(g.id),name:g.name,members:g.members?.map((u:Obj)=>({id:String(u.id),name:[u.first_name,u.last_name].filter(Boolean).join(' ')}))}));}
  async listFriends(){const x=await this.call('get_friends');if(!Array.isArray(x.friends))throw new Error('Unexpected response');return x.friends.map((u:Obj)=>({id:String(u.id),name:[u.first_name,u.last_name].filter(Boolean).join(' ')}));}
  async listExpenses(q:{groupId?:string;limit?:number;offset?:number;datedAfter?:string;datedBefore?:string}){const limit=q.limit??20,offset=q.offset??0;if(!Number.isInteger(limit)||limit<1||limit>100||!Number.isInteger(offset)||offset<0)throw new Error('Invalid page');const query:Record<string,string>={limit:String(limit),offset:String(offset)};if(q.groupId!==undefined&&q.groupId!=='0')query.group_id=String(numericId(q.groupId,true));if(q.datedAfter!==undefined)query.dated_after=q.datedAfter;if(q.datedBefore!==undefined)query.dated_before=q.datedBefore;const x=await this.call('get_expenses',query);if(!Array.isArray(x.expenses))throw new Error('Unexpected response');return x.expenses.map(normalize);}
  async getExpense(id:string){const x=await this.call(`get_expense/${numericId(id)}`);return normalize(x.expense);}
  async createExpense(d:Draft,marker:string){const body:Obj={cost:d.amount,description:d.description,details:[d.notes,marker].filter(Boolean).join('\n'),date:d.date,currency_code:d.currency,group_id:numericId(d.groupId,true)};d.shares.forEach((s,i)=>{body[`users__${i}__user_id`]=numericId(s.userId);body[`users__${i}__paid_share`]=s.paid;body[`users__${i}__owed_share`]=s.owed;});const x=await this.call('create_expense',undefined,body);if(!Array.isArray(x.expenses)||x.expenses.length!==1||x.expenses[0].id==null)throw new Error('Missing unique created expense ID');return String(x.expenses[0].id);}
}
