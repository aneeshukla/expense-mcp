import {matches} from './domain.ts';
import type {Draft} from './domain.ts';
import {ExpenseService} from './service.ts';

// Read-only recovery for creation. Never retries a provider write or unlocks an unresolved source reference.
export async function findRecoveryCandidates(service:ExpenseService,id:string){
  const op=await service.status(id);
  if(op.state!=='sending'&&op.state!=='unknown')throw Error('Only uncertain submissions can be inspected');
  const draft=JSON.parse(op.payload) as Draft,marker='[expense-mcp:'+id+']';
  if(op.remote_id){
    const remote=await service.provider.getExpense(op.remote_id);
    return {id,method:'recorded_remote_id',complete:true,candidateIds:remote.id===op.remote_id&&matches(draft,remote,marker)?[remote.id]:[]};
  }
  const found=new Set<string>();let offset=0;
  for(let page=0;page<20;page++){
    const rows=await service.provider.listExpenses({groupId:draft.groupId,limit:100,offset});
    if(rows.length>100)throw Error('Provider exceeded page size');
    for(const row of rows)if(matches(draft,row,marker))found.add(row.id);
    offset+=rows.length;
    if(rows.length<100)return {id,method:'marker_scan',complete:true,candidateIds:[...found]};
  }
  return {id,method:'marker_scan',complete:false,candidateIds:[...found]};
}
