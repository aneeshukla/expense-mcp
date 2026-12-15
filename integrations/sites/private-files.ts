// No public links, arbitrary URLs, provider credentials or file persistence.
export type ImageMeta={sha256:string;size:number;mimeType:'image/png'|'image/jpeg';filename:'receipt.png'|'receipt.jpg'};
export type ReceiptImage={meta:ImageMeta;bytes:Uint8Array};
export const MAX_IMAGE=5*1024*1024;
export async function inspectImage(input:Uint8Array):Promise<ReceiptImage>{
  if(!(input instanceof Uint8Array)||input.length<16||input.length>MAX_IMAGE)throw Error('Invalid receipt size');
  const bytes=new Uint8Array(input);
  const png=[137,80,78,71,13,10,26,10].every((b,i)=>bytes[i]===b),jpeg=bytes[0]===255&&bytes[1]===216&&bytes[2]===255&&bytes.at(-2)===255&&bytes.at(-1)===217;
  if(!png&&!jpeg)throw Error('PNG or JPEG receipt required');
  const sha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
  return {bytes,meta:{sha256,size:bytes.length,mimeType:png?'image/png':'image/jpeg',filename:png?'receipt.png':'receipt.jpg'}};
}
export function receiptUrl(value:string,expenseId:string){
  const u=new URL(value);
  if(u.origin!=='https://splitwise.s3.amazonaws.com'||u.username||u.password||u.hash||
      !new RegExp('^/uploads/expense/receipt/'+expenseId+'/[A-Za-z0-9_.-]+$').test(u.pathname))throw Error('Unverified receipt origin or path');
  return u;
}
export async function fetchReceiptImage(value:string,expenseId:string,request:typeof fetch){
  const u=receiptUrl(value,expenseId);
  // Never send Splitwise credentials/cookies to storage; do not follow redirects.
  const res=await request(u,{method:'GET',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(15000),headers:{Accept:'image/png,image/jpeg'}});
  if(!res.ok||res.redirected)throw Error('Receipt fetch failed');
  const len=res.headers.get('content-length');
  if(len!==null&&(!/^\d+$/.test(len)||Number(len)>MAX_IMAGE))throw Error('Receipt exceeds size limit');
  const reader=res.body?.getReader();if(!reader)throw Error('Empty image');
  let size=0;const chunks:Uint8Array[]=[];
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>MAX_IMAGE){await reader.cancel();throw Error('Receipt exceeds size limit');}chunks.push(value);}
  const data=new Uint8Array(size);let off=0;for(const c of chunks){data.set(c,off);off+=c.length;}
  const image=await inspectImage(data);
  if(res.headers.get('content-type')?.split(';')[0]?.trim()!==image.meta.mimeType)throw Error('Unexpected image media type');
  return image;
}
export type PrivateFileDelivery={owner:string;account:string;filename:string;mimeType:string;bytes:Uint8Array};
export interface PrivateFiles{
  // Trusted host binds opaque handle to the authenticated owner/account/expense,
  // explicitly uploaded and selected file, purpose and expiry. No URL or path input.
  loadUpload(input:{owner:string;account:string;expenseId:string;fileId:string}):Promise<Uint8Array>;
  // Return only an opaque file ID; actual presentation/download must use the
  // host's authenticated private file delivery with short expiry.
  deliver(input:PrivateFileDelivery):Promise<{fileId:string}>;
}
export function opaqueFileId(id:string){if(typeof id!=='string'||! /^[A-Za-z0-9_-]{16,128}$/.test(id))throw Error('Invalid private file handle');return id;}
