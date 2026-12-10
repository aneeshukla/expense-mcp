import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,symlinkSync,linkSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadLocalReceipt,verifyLocalReceipt} from '../src/local-receipt.ts';
const pdf=Buffer.from('%PDF-1.4\nSynthetic fixture, not a real receipt\n');
function fixture(){const root=mkdtempSync(join(tmpdir(),'expense-mcp-fixture-'));writeFileSync(join(root,'example.txt'),pdf);return root;}
test('private local file yields generic filename, bounded bytes and SHA-256 metadata',()=>{const root=fixture();try{const r=loadLocalReceipt(root,'example.txt');assert.equal(r.meta.mimeType,'application/pdf');assert.equal(r.meta.filename,'receipt.pdf');assert.equal(r.meta.sha256.length,64);assert.equal(verifyLocalReceipt(r,r.meta),true);assert.equal(verifyLocalReceipt({...r,bytes:Buffer.from('%PDF-other')},r.meta),false);}finally{rmSync(root,{recursive:true,force:true});}});
test('traversal, symlinks, hardlinks, unsupported files and oversized files rejected',()=>{const root=fixture();try{symlinkSync(join(root,'example.txt'),join(root,'link'));linkSync(join(root,'example.txt'),join(root,'hard'));writeFileSync(join(root,'not-pdf'),Buffer.from('not a receipt'));writeFileSync(join(root,'big'),Buffer.alloc(10*1024*1024+1));for(const name of ['../example.txt','/etc/passwd','link','hard','example.txt','not-pdf','big'])assert.throws(()=>loadLocalReceipt(root,name));}finally{rmSync(root,{recursive:true,force:true});}});
test('checkout and nonprivate roots refused',()=>{const root=fixture();try{chmodSync(root,0o755);assert.throws(()=>loadLocalReceipt(root,'example.txt'));assert.throws(()=>loadLocalReceipt(process.cwd(),'package.json'));}finally{rmSync(root,{recursive:true,force:true});}});
