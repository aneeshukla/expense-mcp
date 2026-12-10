import {execFileSync} from 'node:child_process';
import {readFileSync,lstatSync} from 'node:fs';
const paths=execFileSync('git',['ls-files','-z'],{encoding:'utf8'}).split('\0').filter(Boolean);
const prohibited=/(?:^|\/)(?:private|secrets|receipts|exports|logs|node_modules|\.env(?:\.[^/]+)?|config\.local\.[^/]+)(?:\/|$)|\.(?:pem|key|p12|pfx|log|csv|tsv|ofx|qfx|qif|eml|mbox|pdf|png|jpe?g|webp|heic|xlsx?|db(?:-wal|-shm)?|sqlite[^/]*)$/i;
const credentials=[
  new RegExp('-----BEGIN (?:RSA |EC |OPENSSH |DSA )?'+'PRIVATE KEY-----'),
  new RegExp('\\b(?:gh[pousr]_|github_pat_)'+'[A-Za-z0-9_]{24,}\\b'),
  new RegExp('\\bAKIA'+'[A-Z0-9]{16}\\b'),
  /(?:^|\n)\s*(?:export\s+)?SPLITWISE_API_KEY\s*=\s*["']?[A-Za-z0-9_-]{20,}/
];
let violations=0;
for(const path of paths){
  if(prohibited.test(path)||!lstatSync(path).isFile()){violations++;continue;}
  const bytes=readFileSync(path);
  if(bytes.length>2*1024*1024||bytes.includes(0)){violations++;continue;}
  if(credentials.some(pattern=>pattern.test(bytes.toString('utf8'))))violations++;
}
if(violations){console.error('Public repository check failed for '+violations+' tracked file(s). Inspect locally; do not print file contents in CI.');process.exitCode=1;}
else console.log('Public repository check passed for '+paths.length+' tracked files.');
