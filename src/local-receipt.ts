import {constants,openSync,closeSync,readSync,fstatSync,lstatSync,realpathSync} from 'node:fs';
import {isAbsolute,relative,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';

const MAX=10*1024*1024;
export type ReceiptMeta={sha256:string;size:number;mimeType:string;filename:string};
export type LoadedReceipt={meta:ReceiptMeta;bytes:Buffer};
function inside(parent:string,child:string){const rel=relative(parent,child);return rel===''||(!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep));}
function identify(bytes:Buffer){
  if(bytes.subarray(0,5).toString('ascii')==='%PDF-')return {mimeType:'application/pdf',filename:'receipt.pdf'};
  if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return {mimeType:'image/png',filename:'receipt.png'};
  if(bytes.subarray(0,3).equals(Buffer.from([255,216,255])))return {mimeType:'image/jpeg',filename:'receipt.jpg'};
  if(['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString('ascii')))return {mimeType:'image/gif',filename:'receipt.gif'};
  throw Error('Only PDF, PNG, JPEG or GIF signatures supported');
}
export function loadLocalReceipt(root:string,filename:string):LoadedReceipt{
  if(!root||!isAbsolute(root))throw Error('Configure an absolute private receipt directory');
  if(!filename||filename==='.'||filename==='..'||/[\\/:]/.test(filename)||/[\x00-\x1f\x7f]/.test(filename)||filename.length>255)throw Error('Use a single filename, no paths');
  const rootStat=lstatSync(root);
  if(!rootStat.isDirectory()||rootStat.isSymbolicLink()||(process.platform!=='win32'&&(rootStat.mode&0o077)!==0))throw Error('Receipt root must be a private real directory (0700)');
  const realRoot=realpathSync(root),project=realpathSync(fileURLToPath(new URL('..',import.meta.url)));
  if(inside(project,realRoot))throw Error('Receipt directory must be outside project checkout');
  const path=resolve(realRoot,filename),before=lstatSync(path);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>MAX)throw Error('Receipt must be a single regular file of at most 10 MiB');
  // Never follow final-component symlinks; POSIX trusted private directory is required.
  if(typeof constants.O_NOFOLLOW!=='number'||constants.O_NOFOLLOW===0)throw Error('Safe no-follow file opening is unavailable on this platform');
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const st=fstatSync(fd);
    if(!st.isFile()||st.nlink!==1||st.dev!==before.dev||st.ino!==before.ino||st.size!==before.size)throw Error('Receipt changed during open');
    const bytes=Buffer.alloc(st.size);let read=0;
    while(read<bytes.length){const n=readSync(fd,bytes,read,bytes.length-read,null);if(!n)throw Error('Receipt changed during read');read+=n;}
    const extra=Buffer.alloc(1);if(readSync(fd,extra,0,1,null)!==0)throw Error('Receipt grew during read');
    const after=fstatSync(fd);if(after.size!==st.size||after.mtimeMs!==st.mtimeMs||after.ctimeMs!==st.ctimeMs)throw Error('Receipt changed during read');
    return {meta:{...identify(bytes),size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')},bytes};
  }finally{closeSync(fd);}
}
export function verifyLocalReceipt(receipt:LoadedReceipt,expected:ReceiptMeta){
  const identity=identify(receipt.bytes);
  return receipt.meta.sha256===expected.sha256&&receipt.meta.size===expected.size&&receipt.meta.mimeType===expected.mimeType&&receipt.meta.filename===expected.filename&&receipt.bytes.length===expected.size&&receipt.bytes.length<=MAX&&identity.mimeType===expected.mimeType&&identity.filename===expected.filename&&createHash('sha256').update(receipt.bytes).digest('hex')===expected.sha256;
}
