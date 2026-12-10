import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
const pkg=JSON.parse(readFileSync('package.json','utf8'));
const allow=new Set(['package.json',"src/approve-batch.ts","src/approve.ts","src/attach-receipt.ts","src/batch.ts","src/cache.ts","src/config.ts","src/domain.ts","src/local-receipt.ts","src/mutate.ts","src/mutations.ts","src/providers/splitwise.ts","src/recovery.ts","src/search.ts","src/server.ts","src/service.ts","src/store.ts","README.md","LICENSE","NOTICE.md","SECURITY.md","PRIVACY.md","AUDIT.md"]);
if(pkg.private!==true)throw Error('Development package must remain private until release approval');
const [result]=JSON.parse(execFileSync('npm',['pack','--dry-run','--json','--ignore-scripts'],{encoding:'utf8',maxBuffer:1024*1024}));
const actual=new Set(result.files.map(f=>f.path));
if([...actual].some(p=>!allow.has(p))||[...allow].some(p=>!actual.has(p)))throw Error('Package file allowlist mismatch; inspect locally without logging contents');
console.log('Package dry-run passed: '+actual.size+' explicitly approved public files; no archive published.');
