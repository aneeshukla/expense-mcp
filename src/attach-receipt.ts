import {createInterface} from 'node:readline/promises';
import {service} from './config.ts';
import {MutationService} from './mutations.ts';
import {loadLocalReceipt} from './local-receipt.ts';
const [id,filename]=process.argv.slice(2);
if(!id||!filename||!process.stdin.isTTY||!process.stdout.isTTY){console.error('Interactive local terminal only: npm run attach-receipt -- EXPENSE_ID FILENAME');process.exit(1);}
const rl=createInterface({input:process.stdin,output:process.stdout});
let s:ReturnType<typeof service>|undefined;
try{
  const receipt=loadLocalReceipt(process.env.EXPENSE_MCP_RECEIPT_DIR??'',filename);
  s=service();
  const m=new MutationService(s.provider,s.store),op=await m.preview(id,{kind:'attach',receipt:receipt.meta});
  console.log(JSON.stringify({id:op.id,state:op.state,plan:JSON.parse(op.payload)},null,2));
  if(op.state!=='previewed')throw Error('Unresolved previous upload');
  if(await rl.question('Type ATTACH to send the reviewed file to Splitwise, where expense participants may see it: ')!=='ATTACH'){await m.cancel(op.id);console.log('Cancelled');}
  else{const result=await m.execute(op.id,op.hash,receipt);console.log(JSON.stringify({id:result.id,state:result.state,verification:result.state==='verified'?'Attachment presence and tracked expense fields verified; remote file bytes not verified':undefined},null,2));if(result.state!=='verified')process.exitCode=1;}
}catch{console.error('Receipt attachment refused or unresolved; inspect status locally and do not retry blindly.');process.exitCode=1;}
finally{rl.close();s?.store.close();}
