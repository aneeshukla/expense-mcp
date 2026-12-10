import {createInterface} from 'node:readline/promises';
import {service} from './config.ts';
import {checkDuplicates,duplicateFingerprint} from './search.ts';
const [id,remoteId]=process.argv.slice(2);
if(!id||!process.stdin.isTTY||!process.stdout.isTTY){console.error('Interactive local terminal only: npm run approve -- OPERATION_ID [REMOTE_ID_FOR_RECONCILIATION]');process.exit(1);}
const s=service(),rl=createInterface({input:process.stdin,output:process.stdout});
try{
  const op=await s.status(id),draft=JSON.parse(op.payload);
  console.log(JSON.stringify({state:op.state,draft,remoteId:remoteId??null},null,2));
  if(!remoteId&&op.state!=='previewed')throw Error('Not an unsent preview; use read-only recovery');
  const reviewed=remoteId?null:await checkDuplicates(s.provider,draft);
  if(reviewed){console.log(JSON.stringify({duplicateReview:reviewed},null,2));if(!reviewed.complete)throw Error('Incomplete duplicate scan');}
  const word=remoteId?'VERIFY':'CREATE';
  if(await rl.question('Type '+word+' to '+(remoteId?'reconcile the chosen remote expense without writing':'submit this exact expense to Splitwise')+': ')!==word){console.log('Cancelled');}
  else{
    if(reviewed){const fresh=await checkDuplicates(s.provider,draft);if(!fresh.complete||duplicateFingerprint(fresh.candidates)!==duplicateFingerprint(reviewed.candidates))throw Error('Duplicate review changed; new approval required');}
    const result=remoteId?await s.reconcile(id,remoteId):await s.execute(id,op.hash);
    console.log(JSON.stringify({id:result.id,state:result.state,remoteId:result.remote_id},null,2));
    if(result.state!=='verified')process.exitCode=1;
  }
}catch{console.error('Operation blocked or unresolved; review locally. No automatic retry.');process.exitCode=1;}
finally{rl.close();s.store.close();}
