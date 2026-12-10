import { createInterface } from 'node:readline/promises';
import { service } from './config.ts';
import { checkDuplicates } from './search.ts';
const [id,remoteId]=process.argv.slice(2);
if(!id||!process.stdin.isTTY||!process.stdout.isTTY){console.error('Use an interactive local terminal: npm run approve -- OPERATION_ID [REMOTE_ID_FOR_RECONCILIATION]');process.exit(1);}
const s=service(),rl=createInterface({input:process.stdin,output:process.stdout});
try{const op=await s.status(id);console.log(JSON.stringify({state:op.state,draft:JSON.parse(op.payload),remoteId:remoteId??null},null,2));if(!remoteId&&op.state==='previewed'){const scan=await checkDuplicates(s.provider,JSON.parse(op.payload));console.log(JSON.stringify({duplicateReview:scan},null,2));if(!scan.complete){console.error('Duplicate scan incomplete; refusing creation until the history can be reviewed.');throw new Error('Incomplete duplicate scan');}}const response=await rl.question(remoteId?'Type VERIFY to read and reconcile this existing remote expense: ':'Type CREATE to submit this exact expense to Splitwise: ');if(response===(remoteId?'VERIFY':'CREATE')){const result=remoteId?await s.reconcile(id,remoteId):await s.execute(id,op.hash);console.log(JSON.stringify({id:result.id,state:result.state,remoteId:result.remote_id},null,2));}else console.log('Cancelled');}finally{rl.close();s.store.close();}
