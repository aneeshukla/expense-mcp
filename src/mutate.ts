import {createInterface} from 'node:readline/promises';
import {service} from './config.ts';
import {MutationService} from './mutations.ts';
const [id,mode='execute']=process.argv.slice(2);
if(!id||!['execute','verify','verify-crash','cancel'].includes(mode)||!process.stdin.isTTY||!process.stdout.isTTY){console.error('Interactive local terminal only: npm run mutate -- MUTATION_ID [verify|verify-crash|cancel]');process.exit(1);}
const s=service(),m=new MutationService(s.provider,s.store),rl=createInterface({input:process.stdin,output:process.stdout});
try{
  const op=await m.status(id),plan=JSON.parse(op.payload);
  if(plan.change.kind==='attach'&&mode==='execute')throw Error('Use the dedicated local receipt command');
  console.log(JSON.stringify({state:op.state,plan},null,2));
  const word=mode==='execute'?String(plan.change.kind).toUpperCase():mode==='verify-crash'?'SENDER STOPPED VERIFY':mode==='verify'?'VERIFY':'CANCEL';
  if(await rl.question('Type '+word+' to '+(mode==='execute'?'submit this exact change to the provider':mode==='verify-crash'?'confirm the interrupted sender has stopped and read back the result without retrying':mode==='verify'?'read back an uncertain result':'discard the unsent preview')+': ')!==word){console.log('No action taken');}
  else{const result=mode==='execute'?await m.execute(id,op.hash):mode==='verify'||mode==='verify-crash'?await m.reconcile(id,mode==='verify-crash'):await m.cancel(id);console.log(JSON.stringify({id:result.id,state:result.state},null,2));}
}catch{console.error('Mutation failed or requires review. No automatic retry.');process.exitCode=1;}
finally{rl.close();s.store.close();}
