import {createInterface} from 'node:readline/promises';
import {service} from './config.ts';
import {BatchService} from './batch.ts';
const [id]=process.argv.slice(2);
if(!id||!process.stdin.isTTY||!process.stdout.isTTY){console.error('Use interactive local terminal: npm run approve-batch -- BATCH_ID');process.exit(1);}
const s=service(),b=new BatchService(s),rl=createInterface({input:process.stdin,output:process.stdout});
try{
  const review=await b.review(id);
  console.log(JSON.stringify(review,null,2));
  if(await rl.question('Type CREATE BATCH to submit the reviewed expenses in order (no rollback): ')!=='CREATE BATCH')console.log('Cancelled');
  else{const result=await b.execute(review);console.log(JSON.stringify(result,null,2));if(!result.complete)process.exitCode=1;}
}catch{console.error('Batch blocked or interrupted. Inspect status locally; do not blindly retry.');process.exitCode=1;}
finally{rl.close();s.store.close();}
